"""Who is watching what. Live viewers stay in memory; each viewing session is one row in `plays`.

Cheap by design: a stream request or a player heartbeat only touches a dict. A sweep every
FLUSH_EVERY seconds writes the sessions that changed, and closes the ones gone quiet.
"""
import time
import asyncio
import logging
import datetime
from bson.objectid import ObjectId
from bson.errors import InvalidId
from FileStream.utils.database import db

# Seen within this many seconds (or a stream still open) counts as watching now
LIVE_SECONDS = 60
# A pause longer than this starts a new session in the history
SESSION_GAP = 15 * 60
FLUSH_EVERY = 30
# Time between two touches counts as watching only if the gap is shorter than this
MAX_STEP = 90
# Sessions shorter than this, and that moved fewer bytes, are probes, not views
MIN_SECONDS = 20
MAX_LIVE = 500

live = {}
_task = None


def client_name(agent: str) -> str:
    agent = (agent or "").lower()
    for needle, name in (("stremio", "Stremio"), ("vlc", "VLC"), ("mpv", "mpv"), ("kodi", "Kodi"),
                         ("infuse", "Infuse"), ("mxplayer", "MX Player"), ("exoplayer", "Android app"),
                         ("lavf", "FFmpeg player"), ("telegram", "Telegram")):
        if needle in agent:
            return name
    if "mozilla" in agent:
        for needle, name in (("iphone", "iPhone"), ("ipad", "iPad"), ("android", "Android"),
                             ("windows", "Windows"), ("mac os", "Mac"), ("linux", "Linux")):
            if needle in agent:
                return f"Browser · {name}"
        return "Browser"
    return "Other app"


async def _file_info(file_id: str) -> dict:
    try:
        found = await db.file.find_one({"_id": ObjectId(file_id)},
                                       {"title": 1, "file_name": 1, "duration": 1, "file_size": 1})
    except (InvalidId, TypeError):
        found = None
    found = found or {}
    return {
        "title": found.get("title") or found.get("file_name") or "Unknown file",
        "duration": float(found.get("duration") or 0),
        "size": int(found.get("file_size") or 0),
    }


async def _session(key: str, file_id: str, user: dict, ip: str, client: str, source: str) -> dict:
    now = time.time()
    entry = live.get(key)
    if entry and now - entry["last"] < SESSION_GAP:
        return entry
    if entry:
        await _close(key, entry)
    if len(live) >= MAX_LIVE:
        oldest = min(live, key=lambda k: live[k]["last"])
        await _close(oldest, live[oldest])
    info = await _file_info(file_id)
    # Players often open two ranges at once: the first one in wins
    if key in live:
        return live[key]
    entry = live[key] = {
        "_id": None, "file": file_id, "title": info["title"], "size": info["size"],
        "account": user["id"] if user else None, "who": user["name"] if user else None,
        "role": user["role"] if user else "guest", "ip": ip, "client": client, "source": source,
        "started": now, "last": now, "seconds": 0.0, "position": 0.0, "duration": info["duration"],
        "bytes": 0, "open": 0, "dirty": True,
    }
    return entry


def _tick(entry: dict) -> None:
    now = time.time()
    step = now - entry["last"]
    if 0 < step < MAX_STEP:
        entry["seconds"] += step
    entry["last"] = now
    entry["dirty"] = True


def _key(file_id: str, user: dict, ip: str) -> str:
    return f"a:{user['id']}:{file_id}" if user else f"ip:{ip}:{file_id}"


async def heartbeat(file_id: str, user: dict, ip: str, agent: str, position: float, duration: float) -> None:
    """The site's own player saves its place every ~10 s while playing."""
    try:
        entry = await _session(_key(file_id, user, ip), file_id, user, ip, client_name(agent), "site")
        entry["source"] = "site"
        entry["position"], entry["duration"] = position, duration or entry["duration"]
        _tick(entry)
    except Exception as e:  # Tracking must never break playback
        logging.warning(f"Activity heartbeat failed: {e!r}")


async def stream_opened(file_id: str, user: dict, ip: str, agent: str, from_bytes: int):
    """Called when /dl starts sending bytes. Returns the live entry, or None."""
    try:
        entry = await _session(_key(file_id, user, ip), file_id, user, ip, client_name(agent), "stream")
        if entry["source"] != "site" and entry["size"] and entry["duration"]:
            # Apps don't report their place; the byte offset is a fair guess
            entry["position"] = entry["duration"] * min(from_bytes / entry["size"], 1)
        entry["open"] += 1
        _tick(entry)
        return entry
    except Exception as e:
        logging.warning(f"Activity tracking failed: {e!r}")
        return None


def stream_sent(entry, size: int) -> None:
    if entry is not None:
        entry["bytes"] += size
        _tick(entry)


def stream_closed(entry) -> None:
    if entry is not None:
        entry["open"] = max(entry["open"] - 1, 0)
        _tick(entry)


def _row(entry: dict) -> dict:
    return {
        "file": entry["file"], "title": entry["title"], "account": entry["account"], "who": entry["who"],
        "role": entry["role"], "ip": entry["ip"], "client": entry["client"], "source": entry["source"],
        "started": entry["started"], "last": entry["last"], "seconds": round(entry["seconds"]),
        "position": round(entry["position"]), "duration": round(entry["duration"]), "bytes": entry["bytes"],
    }


def _worth_keeping(entry: dict) -> bool:
    # Players probe the file (first and last bytes) before they play: that isn't a view
    return entry["seconds"] >= MIN_SECONDS or entry["source"] == "site"


async def _write(entry: dict) -> None:
    if not entry["dirty"] or not _worth_keeping(entry):
        return
    entry["dirty"] = False
    row = _row(entry)
    if entry["_id"] is None:
        # The date field lets Mongo's TTL index drop old history on its own
        row["created_at"] = datetime.datetime.now(datetime.timezone.utc)
        entry["_id"] = (await db.plays.insert_one(row)).inserted_id
    else:
        await db.plays.update_one({"_id": entry["_id"]}, {"$set": row})


async def _close(key: str, entry: dict) -> None:
    live.pop(key, None)
    await _write(entry)


async def flush() -> None:
    now = time.time()
    for key, entry in list(live.items()):
        try:
            if entry["open"] == 0 and now - entry["last"] > SESSION_GAP:
                await _close(key, entry)
            else:
                await _write(entry)
        except Exception as e:
            logging.warning(f"Saving watch history failed: {e!r}")


async def _loop() -> None:
    while True:
        await asyncio.sleep(FLUSH_EVERY)
        await flush()


def start() -> None:
    global _task
    if _task is None:
        _task = asyncio.create_task(_loop())


def watching_now() -> list:
    now = time.time()
    rows = []
    for entry in live.values():
        if not entry["open"] and (now - entry["last"] > LIVE_SECONDS or not _worth_keeping(entry)):
            continue
        rows.append({**_row(entry), "open": entry["open"] > 0})
    rows.sort(key=lambda row: -row["started"])
    return rows
