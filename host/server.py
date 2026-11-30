import asyncio
import email.utils
import http
import json
import logging
import mimetypes
import ssl
import struct
import urllib.parse
from pathlib import Path
from typing import Callable, Dict, Optional, Set

import websockets

from gamepad_driver import BaseGamepadDriver, create_gamepad_driver
from protocol import MSG_TYPE_NEUTRAL, ProtocolParser, Watchdog

logger = logging.getLogger("Server")

RUMBLE_MSG_TYPE = 0x02
RUMBLE_FRAME_FORMAT = "BBBB"
RUMBLE_FRAME_SIZE   = struct.calcsize(RUMBLE_FRAME_FORMAT)

STATIC_MIME_TYPES = {
    ".html":        "text/html; charset=utf-8",
    ".htm":         "text/html; charset=utf-8",
    ".js":          "application/javascript; charset=utf-8",
    ".mjs":         "application/javascript; charset=utf-8",
    ".css":         "text/css; charset=utf-8",
    ".json":        "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json",
    "manifest.json": "application/manifest+json",
    ".svg":         "image/svg+xml",
    ".png":         "image/png",
    ".jpg":         "image/jpeg",
    ".jpeg":        "image/jpeg",
    ".gif":         "image/gif",
    ".webp":        "image/webp",
    ".ico":         "image/x-icon",
    ".woff":        "font/woff",
    ".woff2":       "font/woff2",
    ".txt":         "text/plain; charset=utf-8",
}


def _websockets_major() -> int:
    try:
        return int(str(websockets.__version__).split(".")[0])
    except Exception:
        return 13


def build_static_process_request(client_dir: Path) -> Callable:
    base_dir = client_dir.resolve()
    modern = _websockets_major() >= 13

    def _respond(status: http.HTTPStatus, content_type: str, body: bytes,
                 content_length: Optional[int] = None):
        length = len(body) if content_length is None else content_length
        raw_headers = [
            ("Date", email.utils.formatdate(usegmt=True)),
            ("Content-Type", content_type),
            ("Content-Length", str(length)),
            ("Cache-Control", "no-store, must-revalidate"),
            ("Connection", "close"),
        ]
        if modern:
            from websockets.datastructures import Headers
            from websockets.http11 import Response
            return Response(status.value, status.phrase, Headers(raw_headers), body)
        return (status, raw_headers, body)

    def _text(status: http.HTTPStatus):
        return _respond(status, "text/plain; charset=utf-8", status.phrase.encode() + b"\n")

    def _resolve(raw_path: str):
        path = raw_path.split("?", 1)[0].split("#", 1)[0]
        path = urllib.parse.unquote(path)
        if "\x00" in path:
            return http.HTTPStatus.FORBIDDEN, None
        path = path.replace("\\", "/")
        if path in ("", "/"):
            path = "/index.html"
        parts = []
        for seg in path.split("/"):
            if seg in ("", "."):
                continue
            if seg == "..":
                if not parts:
                    return http.HTTPStatus.FORBIDDEN, None
                parts.pop()
                continue
            if ":" in seg:
                return http.HTTPStatus.FORBIDDEN, None
            parts.append(seg)
        try:
            candidate = base_dir.joinpath(*parts).resolve()
            if candidate != base_dir and not candidate.is_relative_to(base_dir):
                return http.HTTPStatus.FORBIDDEN, None
        except Exception:
            return http.HTTPStatus.FORBIDDEN, None
        if not candidate.is_file():
            return http.HTTPStatus.NOT_FOUND, None
        return http.HTTPStatus.OK, candidate

    def _handle(raw_path: str, headers, method: str):
        if (headers.get("Upgrade") or "").strip().lower() == "websocket":
            return None
        if method not in ("GET", "HEAD"):
            return _text(http.HTTPStatus.METHOD_NOT_ALLOWED)
        status, file_path = _resolve(raw_path)
        if file_path is None:
            return _text(status)
        content_type = (
            STATIC_MIME_TYPES.get(
                "manifest.json" if file_path.name.lower() == "manifest.json"
                else file_path.suffix.lower()
            )
            or mimetypes.guess_type(str(file_path))[0]
            or "application/octet-stream"
        )
        data = file_path.read_bytes()
        if method == "HEAD":
            return _respond(http.HTTPStatus.OK, content_type, b"", content_length=len(data))
        return _respond(http.HTTPStatus.OK, content_type, data)

    if modern:
        def process_request(connection, request):
            return _handle(request.path, request.headers, getattr(request, "method", "GET").upper())
    else:
        def process_request(path, request_headers):
            return _handle(path, request_headers, "GET")

    return process_request


def _is_ws_open(websocket) -> bool:
    state = getattr(websocket, "state", None)
    if state is not None:
        return getattr(state, "name", None) == "OPEN"
    return bool(getattr(websocket, "open", False))


class ControllerServer:
    def __init__(
        self,
        driver: BaseGamepadDriver,
        client_dir: Path,
        host: str = "0.0.0.0",
        http_port: Optional[int] = None,
        ws_port: int = 8765,
        port: Optional[int] = None,
        force_mock: bool = False,
        ssl_context: Optional[ssl.SSLContext] = None,
        unified: bool = True,
        process_request: Optional[Callable] = None,
    ):
        self.ssl_context = ssl_context
        self.unified     = unified
        self.process_request = (
            process_request
            if process_request is not None
            else build_static_process_request(client_dir)
        )
        self.driver      = driver
        self.client_dir  = client_dir
        self.host        = host
        self.ws_port     = port if port is not None else ws_port
        self.http_port   = self.ws_port
        self.force_mock  = force_mock

        self.ws_server   = None
        self._stopped    = False
        self.active_websockets: Set = set()
        self._ws_players: Dict = {}

        self._player_counter = 0

    def _attach_rumble_callback(self):
        if self.driver is None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None
        self.driver.set_rumble_callback(self._on_driver_rumble, loop=loop)

    def _on_driver_rumble(self, low: int, high: int):
        if not self._ws_players:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        for ws, player_slot in list(self._ws_players.items()):
            if not _is_ws_open(ws):
                continue
            frame = struct.pack(
                RUMBLE_FRAME_FORMAT,
                RUMBLE_MSG_TYPE,
                low & 0xFF,
                high & 0xFF,
                player_slot & 0xFF,
            )
            loop.create_task(self._send_rumble_frame(ws, frame))

    def ensure_driver_ready(self):
        if self.driver is None:
            self.driver = create_gamepad_driver(force_mock=self.force_mock)
            self._attach_rumble_callback()
        elif self.driver.is_mock and not self.force_mock:
            new_driver = create_gamepad_driver(force_mock=False)
            if not new_driver.is_mock:
                print(f"[GamepadDriver] Permitted! Upgraded to native device: {new_driver.device_name}")
                try:
                    self.driver.close()
                except Exception:
                    pass
                self.driver = new_driver
                self._attach_rumble_callback()
            else:
                self.driver.ensure_initialized()
        else:
            self.driver.ensure_initialized()

    async def _ws_handler(self, websocket):
        remote    = websocket.remote_address
        client_id = f"{remote[0]}:{remote[1]}" if remote else "unknown"

        self._player_counter = (self._player_counter % 4) + 1
        player_slot = self._player_counter
        player_label = f"P{player_slot}"
        print(f"[WS] {player_label} connected ← {client_id}")

        try:
            self.ensure_driver_ready()
        except Exception as e:
            print(f"[GamepadDriver] Init error on connection: {e}")

        parser   = ProtocolParser()
        watchdog = Watchdog(
            on_stale     = self._make_stale_cb(client_id, websocket, player_slot),
            on_recovered = self._make_recovered_cb(client_id, websocket, player_slot),
            timeout_seconds=0.25,
        )

        self.active_websockets.add(websocket)
        self._ws_players[websocket] = player_slot
        watchdog.start()
        watchdog.feed()

        try:
            await websocket.send(json.dumps({
                "type":   "welcome",
                "driver": self.driver.device_name,
                "is_mock": self.driver.is_mock,
                "proto":  3,
                "player": player_label,
            }))
        except Exception:
            pass

        try:
            async for message in websocket:
                if isinstance(message, bytes):
                    await self._handle_binary(message, parser, watchdog, client_id)
                elif isinstance(message, str):
                    await self._handle_text(message, websocket, player_label)

        except websockets.exceptions.ConnectionClosed:
            pass
        except Exception as exc:
            print(f"[WS] Error from {client_id}: {exc}")
        finally:
            print(f"[WS] {player_label} disconnected ← {client_id}")
            watchdog.stop()
            self.active_websockets.discard(websocket)
            self._ws_players.pop(websocket, None)
            if not self.active_websockets:
                self.driver.reset()

    async def _send_rumble_frame(self, websocket, frame: bytes):
        try:
            if _is_ws_open(websocket):
                await websocket.send(frame)
        except Exception:
            pass

    async def _handle_binary(self, data: bytes, parser: ProtocolParser,
                             watchdog: Watchdog, client_id: str):
        if parser.is_neutral_frame(data):
            print(f"[WS] Neutral frame ← {client_id}  → zeroing gamepad.")
            self.driver.reset()
            watchdog.feed()
            return

        state = parser.unpack(data)
        if state is not None:
            watchdog.feed()
            self.driver.update(state)

    async def _handle_text(self, message: str, websocket, player_label: str = "P1"):
        try:
            data = json.loads(message)
        except json.JSONDecodeError:
            return

        mtype = (data.get("type") or "").lower()
        if mtype in ("hello", "welcome"):
            self.ensure_driver_ready()
            await websocket.send(json.dumps({
                "type":   "welcome",
                "driver": self.driver.device_name,
                "is_mock": self.driver.is_mock,
                "proto":  3,
                "player": player_label,
            }))
            return

        if mtype == "ping":
            await websocket.send(
                json.dumps({"type": "pong", "t": data.get("t", 0)})
            )
        elif mtype == "rumble_request":
            await websocket.send(json.dumps({
                "type":    "rumble",
                "lowFreq": data.get("weak",   0.5),
                "highFreq":data.get("strong", 0.5),
                "duration":data.get("duration", 150),
            }))

    def _make_stale_cb(self, client_id: str, ws, player_slot: int):
        def _on_stale():
            print(f"[Watchdog] STALE ← {client_id}  → reset()")
            self.driver.reset()
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(self._push_status(ws, "STALE", player_slot))
            except RuntimeError:
                pass
        return _on_stale

    def _make_recovered_cb(self, client_id: str, ws, player_slot: int):
        def _on_recovered():
            print(f"[Watchdog] Recovered ← {client_id}")
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(self._push_status(ws, "ACTIVE", player_slot))
            except RuntimeError:
                pass
        return _on_recovered

    async def _push_status(self, websocket, state: str, player_slot: int):
        try:
            if _is_ws_open(websocket):
                await websocket.send(json.dumps({
                    "type":   "status",
                    "state":  state,
                    "player": f"P{player_slot}",
                }))
        except Exception:
            pass

    async def start_ws(self):
        self.ws_server = await websockets.serve(
            self._ws_handler,
            self.host,
            self.ws_port,
            process_request=self.process_request,
            ping_interval=10,
            ping_timeout=5,
            max_size=1024,
            ssl=self.ssl_context,
        )
        if self.unified:
            http_scheme = "https" if self.ssl_context else "http"
            ws_scheme = "wss" if self.ssl_context else "ws"
            print(
                f"[Server] Unified {http_scheme.upper()}+{ws_scheme.upper()} server on "
                f"{http_scheme}://{self.host}:{self.ws_port}"
            )
        else:
            scheme = "wss" if self.ssl_context else "ws"
            print(f"[WS] Input server on {scheme}://{self.host}:{self.ws_port}")

    async def start(self):
        self._stopped = False
        self._attach_rumble_callback()
        await self.start_ws()

    async def stop(self):
        if self._stopped:
            return
        self._stopped = True
        print("\n[Server] Shutting down…")
        try:
            sockets = list(self.active_websockets)
            if sockets:
                try:
                    await asyncio.wait_for(
                        asyncio.gather(*(ws.close() for ws in sockets), return_exceptions=True),
                        timeout=2.0,
                    )
                except (asyncio.TimeoutError, asyncio.CancelledError, Exception):
                    pass
            if self.ws_server:
                self.ws_server.close()
                try:
                    await asyncio.wait_for(self.ws_server.wait_closed(), timeout=2.0)
                except (asyncio.TimeoutError, asyncio.CancelledError, Exception):
                    pass
        finally:
            try:
                if self.driver is not None:
                    self.driver.close()
            except Exception:
                pass
            print("[Server] Done.")
