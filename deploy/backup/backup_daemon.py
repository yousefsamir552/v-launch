#!/usr/bin/env python3
"""Joneer ERP — 6x Daily Africa/Cairo Automated Backup & Non-Destructive rclone Daemon.

Responsibilities:
1. Schedule exact Africa/Cairo slots (DST-safe via ``zoneinfo.ZoneInfo("Africa/Cairo")``):
   10:00, 12:00, 14:00, 16:00, 18:00, and 00:00 local Cairo time.
2. Step 1 (Local Snapshot — always succeeds offline, zero auto-deletion):
   Runs ``python manage.py create_factory_backup --label <slot>`` to create a
   timestamped PostgreSQL ``.dump`` + ``.meta.json`` inside ``BACKUP_ROOT/db/``.
   NEVER deletes older local backups or local media files.
3. Step 2 (Non-Destructive Incremental Google Drive Sync via ``rclone``):
   Uses ONLY ``rclone copy --backup-dir`` (NEVER ``rclone sync``, ``delete``, or ``purge``)
   so zero files are ever deleted on Google Drive and prior versions are archived under
   ``<remote>/archive/<timestamp>/``.
4. Offline Internet Resilience & Automatic Catch-Up:
   If ISP internet is disconnected during a scheduled slot, local DB backup still completes,
   ``BACKUP_ROOT/last_gdrive_sync.json`` is atomically updated with ``pending_sync = true``
   and ``status = "offline_pending_retry"``, and the daemon automatically retries the
   ``rclone copy`` catch-up every 10 minutes (without taking a duplicate DB dump) until
   internet connectivity returns.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta
import json
import logging
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
from typing import Callable, Dict, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

CAIRO_TZ = ZoneInfo("Africa/Cairo")
SCHEDULE_SLOTS_CAIRO: Tuple[str, ...] = (
    "10:00",
    "12:00",
    "14:00",
    "16:00",
    "18:00",
    "00:00",
)
DEFAULT_CATCHUP_INTERVAL_SECONDS = 600  # 10 minutes
SYNC_STATE_FILENAME = "last_gdrive_sync.json"

SAFE_SLOT_RE = re.compile(r"[^a-zA-Z0-9_-]+")

logger = logging.getLogger("joneer.backup_daemon")


# ---------------------------------------------------------------------------
# Schedule & Cairo Timezone Helpers (DST-Safe)
# ---------------------------------------------------------------------------
def sanitize_slot_name(slot: str, default: str = "scheduled") -> str:
    cleaned = SAFE_SLOT_RE.sub("_", str(slot or "").strip()).strip("_-").lower()[:40]
    return cleaned or default


def parse_slot_times(
    slots: Sequence[str] = SCHEDULE_SLOTS_CAIRO,
) -> List[Tuple[int, int]]:
    """Parses ``HH:MM`` slot strings into sorted ``(hour, minute)`` tuples."""
    parsed: List[Tuple[int, int]] = []
    for raw in slots:
        parts = str(raw).strip().split(":")
        if len(parts) != 2:
            raise ValueError(f"Invalid Cairo schedule slot: {raw!r}")
        hour = int(parts[0])
        minute = int(parts[1])
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            raise ValueError(f"Out-of-range Cairo schedule slot: {raw!r}")
        parsed.append((hour, minute))
    return sorted(set(parsed))


def slot_label_for_time(hour: int, minute: int) -> str:
    return f"slot_{hour:02d}{minute:02d}"


def compute_cairo_slots_for_date(
    target_date,
    slots: Sequence[str] = SCHEDULE_SLOTS_CAIRO,
) -> List[Tuple[datetime, str]]:
    """Returns all scheduled Cairo-aware ``(datetime, slot_label)`` entries for a date."""
    results: List[Tuple[datetime, str]] = []
    for hour, minute in parse_slot_times(slots):
        slot_dt = datetime(
            target_date.year,
            target_date.month,
            target_date.day,
            hour,
            minute,
            0,
            tzinfo=CAIRO_TZ,
        )
        results.append((slot_dt, slot_label_for_time(hour, minute)))
    return results


def compute_next_cairo_slot(
    now: Optional[datetime] = None,
    slots: Sequence[str] = SCHEDULE_SLOTS_CAIRO,
) -> Tuple[datetime, str]:
    """Returns the next strictly-future ``(cairo_dt, slot_label)`` in Africa/Cairo timezone.

    Handles Egypt DST spring-forward / fall-back transitions cleanly because wall-clock
    slot datetimes are constructed directly with ``ZoneInfo("Africa/Cairo")``.
    """
    if now is None:
        now_cairo = datetime.now(CAIRO_TZ)
    elif now.tzinfo is None:
        now_cairo = now.replace(tzinfo=CAIRO_TZ)
    else:
        now_cairo = now.astimezone(CAIRO_TZ)

    today = now_cairo.date()
    for day_offset in (0, 1, 2):
        candidate_date = today + timedelta(days=day_offset)
        for slot_dt, label in compute_cairo_slots_for_date(candidate_date, slots=slots):
            if slot_dt > now_cairo:
                return slot_dt, label

    raise RuntimeError("Failed to resolve next Africa/Cairo backup slot.")


# ---------------------------------------------------------------------------
# Atomic Telemetry Persistence (`BACKUP_ROOT/last_gdrive_sync.json`)
# ---------------------------------------------------------------------------
def sync_state_path(backup_root: Path) -> Path:
    return Path(backup_root) / SYNC_STATE_FILENAME


def read_sync_state(backup_root: Path) -> Dict:
    path = sync_state_path(backup_root)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def write_sync_state_atomic(backup_root: Path, payload: Dict) -> Path:
    """Atomically writes ``BACKUP_ROOT/last_gdrive_sync.json`` via ``.tmp`` + ``os.replace``."""
    root = Path(backup_root)
    root.mkdir(parents=True, exist_ok=True)
    target = sync_state_path(root)
    tmp_path = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    tmp_path.write_text(serialized, encoding="utf-8")
    os.replace(str(tmp_path), str(target))
    return target


def format_cairo_display(dt: datetime) -> str:
    cairo_dt = dt.astimezone(CAIRO_TZ)
    return cairo_dt.strftime("%Y-%m-%d %H:%M")


# ---------------------------------------------------------------------------
# Non-Destructive rclone Command Builder (Zero Remote Deletion)
# ---------------------------------------------------------------------------
def is_rclone_configured(
    remote: str,
    config_path: Optional[Path] = None,
) -> Tuple[bool, str]:
    clean_remote = str(remote or "").strip().rstrip("/")
    if not clean_remote:
        return False, "RCLONE_REMOTE is empty"
    if config_path is not None:
        cfg = Path(config_path)
        if not cfg.is_file() or cfg.stat().st_size == 0:
            return False, f"rclone config not found or empty at {cfg}"
    return True, ""


def build_rclone_commands(
    *,
    backup_root: Path,
    media_root: Path,
    remote: str,
    stamp: str,
    rclone_bin: str = "rclone",
    rclone_config: Optional[Path] = None,
) -> List[List[str]]:
    """Constructs strictly non-destructive ``rclone copy --backup-dir`` commands.

    Guarantees:
    - Uses ``rclone copy`` (NEVER ``sync``, ``delete``, ``deletefile``, ``purge``, or ``rmdirs``).
    - Uses ``--backup-dir <remote>/archive/<stamp>/...`` so overwritten files are archived remotely.
    - Transfers only newly added or modified files (fast incremental factory WAN usage).
    """
    clean_remote = str(remote or "").strip().rstrip("/")
    if not clean_remote:
        raise ValueError("RCLONE_REMOTE must be non-empty when building rclone commands.")

    cfg_args: List[str] = []
    if rclone_config is not None:
        cfg_args = ["--config", str(rclone_config)]

    db_dir = Path(backup_root) / "db"
    media_dir = Path(media_root)

    db_cmd = [
        rclone_bin,
        "copy",
        str(db_dir),
        f"{clean_remote}/databases",
        "--backup-dir",
        f"{clean_remote}/archive/{stamp}/databases",
        "--transfers",
        "2",
        "--contimeout",
        "15s",
        "--timeout",
        "120s",
        "--retries",
        "2",
        *cfg_args,
    ]

    media_cmd = [
        rclone_bin,
        "copy",
        str(media_dir),
        f"{clean_remote}/media",
        "--backup-dir",
        f"{clean_remote}/archive/{stamp}/media",
        "--transfers",
        "4",
        "--contimeout",
        "15s",
        "--timeout",
        "120s",
        "--retries",
        "2",
        *cfg_args,
    ]

    return [db_cmd, media_cmd]


# ---------------------------------------------------------------------------
# Backup & Sync Execution Engine
# ---------------------------------------------------------------------------
def _default_run_subprocess(cmd: List[str], timeout: int = 900) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def run_local_db_backup(
    *,
    slot: str,
    backend_dir: Path,
    backup_root: Path,
    python_bin: str = sys.executable,
    runner: Callable[..., subprocess.CompletedProcess] = _default_run_subprocess,
) -> Dict:
    """Step 1: Creates a local PostgreSQL snapshot via ``manage.py create_factory_backup``."""
    clean_slot = sanitize_slot_name(slot, default="scheduled")
    manage_py = Path(backend_dir) / "manage.py"
    cmd = [
        python_bin,
        str(manage_py),
        "create_factory_backup",
        "--label",
        clean_slot,
        "--output-dir",
        str(backup_root),
    ]
    logger.info("Starting local DB snapshot (slot=%s)...", clean_slot)
    proc = runner(cmd, timeout=600)
    if proc.returncode != 0:
        err_tail = (proc.stderr or proc.stdout or "").strip()[-400:]
        raise RuntimeError(f"create_factory_backup failed (code={proc.returncode}): {err_tail}")
    logger.info("Local DB snapshot completed (slot=%s).", clean_slot)
    return {
        "ok": True,
        "slot": clean_slot,
        "stdout": (proc.stdout or "").strip(),
    }


def run_rclone_gdrive_sync(
    *,
    backup_root: Path,
    media_root: Path,
    remote: str,
    slot: str = "scheduled",
    rclone_config: Optional[Path] = None,
    rclone_bin: Optional[str] = None,
    now: Optional[datetime] = None,
    runner: Callable[..., subprocess.CompletedProcess] = _default_run_subprocess,
    local_backup_at_cairo: Optional[str] = None,
) -> Dict:
    """Step 2: Non-destructive incremental Google Drive sync with offline retry tracking."""
    now_cairo = (now.astimezone(CAIRO_TZ) if now is not None else datetime.now(CAIRO_TZ))
    clean_slot = sanitize_slot_name(slot, default="scheduled")
    clean_remote = str(remote or "").strip().rstrip("/")

    prev_state = read_sync_state(backup_root)
    prev_synced_at = prev_state.get("synced_at")
    prev_synced_at_cairo = prev_state.get("synced_at_cairo")
    prev_local_at = local_backup_at_cairo or prev_state.get("last_local_backup_at_cairo")
    prev_retry_count = int(prev_state.get("retry_count") or 0)

    configured, reason = is_rclone_configured(clean_remote, config_path=rclone_config)
    if not configured:
        state = {
            "status": "not_configured",
            "pending_sync": False,
            "synced_at": prev_synced_at,
            "synced_at_cairo": prev_synced_at_cairo,
            "remote_target": clean_remote,
            "slot": clean_slot,
            "last_attempt_at_cairo": now_cairo.isoformat(),
            "last_local_backup_at_cairo": prev_local_at,
            "last_error": "",
            "retry_count": 0,
            "reason": reason,
            "message": "Google Drive (rclone) غير مضبوط بعد — النسخ الاحتياطي المحلي يعمل بشكل طبيعي.",
            "schedule_slots_cairo": list(SCHEDULE_SLOTS_CAIRO),
        }
        write_sync_state_atomic(backup_root, state)
        logger.info("Skipping Google Drive sync (%s). Local backup remains intact.", reason)
        return state

    resolved_bin = rclone_bin or shutil.which("rclone") or "rclone"
    Path(backup_root, "db").mkdir(parents=True, exist_ok=True)
    Path(media_root).mkdir(parents=True, exist_ok=True)

    stamp = now_cairo.strftime("%Y-%m-%d_%H%M%S")
    commands = build_rclone_commands(
        backup_root=backup_root,
        media_root=media_root,
        remote=clean_remote,
        stamp=stamp,
        rclone_bin=resolved_bin,
        rclone_config=rclone_config,
    )

    try:
        for idx, cmd in enumerate(commands, start=1):
            target_label = "databases" if idx == 1 else "media"
            logger.info("Running non-destructive rclone copy for %s -> %s", target_label, clean_remote)
            proc = runner(cmd, timeout=900)
            if proc.returncode != 0:
                err_text = (proc.stderr or proc.stdout or f"exit code {proc.returncode}").strip()[-400:]
                raise RuntimeError(f"rclone copy ({target_label}) failed: {err_text}")
    except Exception as exc:
        err_msg = str(exc).strip()[:400]
        state = {
            "status": "offline_pending_retry",
            "pending_sync": True,
            "synced_at": prev_synced_at,
            "synced_at_cairo": prev_synced_at_cairo,
            "remote_target": clean_remote,
            "slot": clean_slot,
            "last_attempt_at_cairo": now_cairo.isoformat(),
            "last_local_backup_at_cairo": prev_local_at,
            "last_error": err_msg,
            "retry_count": prev_retry_count + 1,
            "message": "تعذر الاتصال بـ Google Drive (انقطاع إنترنت مؤقت) — تم حفظ النسخة محلياً وستُعاد المزامنة تلقائياً كل 10 دقائق.",
            "schedule_slots_cairo": list(SCHEDULE_SLOTS_CAIRO),
        }
        write_sync_state_atomic(backup_root, state)
        logger.warning("Google Drive sync failed (marked offline_pending_retry): %s", err_msg)
        return state

    state = {
        "status": "synced",
        "pending_sync": False,
        "synced_at": now_cairo.isoformat(),
        "synced_at_cairo": format_cairo_display(now_cairo),
        "remote_target": clean_remote,
        "slot": clean_slot,
        "last_attempt_at_cairo": now_cairo.isoformat(),
        "last_local_backup_at_cairo": prev_local_at,
        "last_error": "",
        "retry_count": 0,
        "message": "تمت المزامنة التزايدية غير الهدامة مع Google Drive بنجاح.",
        "schedule_slots_cairo": list(SCHEDULE_SLOTS_CAIRO),
    }
    write_sync_state_atomic(backup_root, state)
    logger.info("Google Drive sync succeeded cleanly at %s.", state["synced_at_cairo"])
    return state


def run_backup_cycle(
    *,
    slot: str = "scheduled",
    backend_dir: Path,
    backup_root: Path,
    media_root: Path,
    remote: str,
    rclone_config: Optional[Path] = None,
    rclone_bin: Optional[str] = None,
    now: Optional[datetime] = None,
    db_backup_fn: Optional[Callable[..., Dict]] = None,
    runner: Callable[..., subprocess.CompletedProcess] = _default_run_subprocess,
) -> Dict:
    """Executes one complete backup cycle: Step 1 (Local DB) + Step 2 (Non-Destructive rclone)."""
    now_cairo = (now.astimezone(CAIRO_TZ) if now is not None else datetime.now(CAIRO_TZ))
    clean_slot = sanitize_slot_name(slot, default="scheduled")

    if db_backup_fn is not None:
        db_result = db_backup_fn(slot=clean_slot, backup_root=backup_root)
    else:
        db_result = run_local_db_backup(
            slot=clean_slot,
            backend_dir=backend_dir,
            backup_root=backup_root,
            runner=runner,
        )

    sync_state = run_rclone_gdrive_sync(
        backup_root=backup_root,
        media_root=media_root,
        remote=remote,
        slot=clean_slot,
        rclone_config=rclone_config,
        rclone_bin=rclone_bin,
        now=now_cairo,
        runner=runner,
        local_backup_at_cairo=now_cairo.isoformat(),
    )
    return {
        "db_backup": db_result,
        "remote_sync": sync_state,
    }


def run_catchup_sync_if_pending(
    *,
    backup_root: Path,
    media_root: Path,
    remote: str,
    rclone_config: Optional[Path] = None,
    rclone_bin: Optional[str] = None,
    now: Optional[datetime] = None,
    runner: Callable[..., subprocess.CompletedProcess] = _default_run_subprocess,
) -> Optional[Dict]:
    """Checks ``last_gdrive_sync.json`` and runs rclone catch-up ONLY if ``pending_sync == True``."""
    state = read_sync_state(backup_root)
    if not state.get("pending_sync"):
        return None
    logger.info("Detected pending offline Google Drive sync — attempting catch-up...")
    return run_rclone_gdrive_sync(
        backup_root=backup_root,
        media_root=media_root,
        remote=remote,
        slot=f"{state.get('slot') or 'scheduled'}_catchup",
        rclone_config=rclone_config,
        rclone_bin=rclone_bin,
        now=now,
        runner=runner,
    )


# ---------------------------------------------------------------------------
# Continuous Daemon Loop & CLI Entrypoint
# ---------------------------------------------------------------------------
def run_daemon_loop(
    *,
    backend_dir: Path,
    backup_root: Path,
    media_root: Path,
    remote: str,
    rclone_config: Optional[Path],
    catchup_interval_seconds: int = DEFAULT_CATCHUP_INTERVAL_SECONDS,
) -> None:
    stop_requested = False

    def _handle_stop(signum, _frame):
        nonlocal stop_requested
        logger.info("Received signal %s — shutting down backup daemon gracefully.", signum)
        stop_requested = True

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    logger.info(
        "Joneer ERP Backup Daemon started (Africa/Cairo slots: %s | catch-up every %ss | remote=%s)",
        ", ".join(SCHEDULE_SLOTS_CAIRO),
        catchup_interval_seconds,
        remote or "<not configured>",
    )

    next_slot_dt, next_slot_label = compute_next_cairo_slot()
    logger.info("Next scheduled Cairo backup slot: %s (%s)", next_slot_dt.isoformat(), next_slot_label)
    last_catchup_check = time.monotonic()

    while not stop_requested:
        now_cairo = datetime.now(CAIRO_TZ)
        if now_cairo >= next_slot_dt:
            try:
                run_backup_cycle(
                    slot=next_slot_label,
                    backend_dir=backend_dir,
                    backup_root=backup_root,
                    media_root=media_root,
                    remote=remote,
                    rclone_config=rclone_config,
                )
            except Exception as exc:
                logger.exception("Backup cycle failed for slot %s: %s", next_slot_label, exc)
            next_slot_dt, next_slot_label = compute_next_cairo_slot(now=datetime.now(CAIRO_TZ))
            logger.info("Next scheduled Cairo backup slot: %s (%s)", next_slot_dt.isoformat(), next_slot_label)
            last_catchup_check = time.monotonic()
            continue

        # Periodic 10-minute offline catch-up check (no duplicate DB dump)
        elapsed_since_catchup = time.monotonic() - last_catchup_check
        if elapsed_since_catchup >= catchup_interval_seconds:
            try:
                run_catchup_sync_if_pending(
                    backup_root=backup_root,
                    media_root=media_root,
                    remote=remote,
                    rclone_config=rclone_config,
                )
            except Exception as exc:
                logger.exception("Catch-up sync check raised error: %s", exc)
            last_catchup_check = time.monotonic()

        seconds_to_slot = max(1.0, (next_slot_dt - datetime.now(CAIRO_TZ)).total_seconds())
        seconds_to_catchup = max(1.0, catchup_interval_seconds - (time.monotonic() - last_catchup_check))
        sleep_seconds = min(30.0, seconds_to_slot, seconds_to_catchup)
        time.sleep(sleep_seconds)


def _resolve_default_paths() -> Tuple[Path, Path, Path, Optional[Path]]:
    repo_backend = Path(__file__).resolve().parent.parent.parent / "backend"
    if not (repo_backend / "manage.py").is_file():
        repo_backend = Path("/app/backend")
    backup_root = Path(os.environ.get("BACKUP_ROOT", "/data/backups")).resolve()
    media_root = Path(os.environ.get("MEDIA_ROOT", "/data/media")).resolve()
    rclone_cfg_env = os.environ.get("RCLONE_CONFIG", "/config/rclone/rclone.conf").strip()
    rclone_config = Path(rclone_cfg_env) if rclone_cfg_env else None
    return repo_backend, backup_root, media_root, rclone_config


def main(argv: Optional[Sequence[str]] = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [backup-daemon] %(levelname)s %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    parser = argparse.ArgumentParser(
        description="Joneer ERP 6x Daily Cairo Backup & Non-Destructive rclone Google Drive Sync"
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--daemon", action="store_true", help="Run continuous Cairo scheduler + offline catch-up loop.")
    mode.add_argument("--once", action="store_true", help="Run a single local DB backup + rclone sync cycle.")
    mode.add_argument("--sync-only", action="store_true", help="Run only the non-destructive rclone sync step.")
    parser.add_argument("--slot", default="manual", help="Backup label/slot name (e.g. manual, slot_1000).")
    args = parser.parse_args(argv)

    backend_dir, backup_root, media_root, rclone_config = _resolve_default_paths()
    remote = os.environ.get("RCLONE_REMOTE", "").strip()
    catchup_interval = int(
        os.environ.get("BACKUP_CATCHUP_INTERVAL_SECONDS", str(DEFAULT_CATCHUP_INTERVAL_SECONDS))
    )

    if args.sync_only:
        run_rclone_gdrive_sync(
            backup_root=backup_root,
            media_root=media_root,
            remote=remote,
            slot=args.slot,
            rclone_config=rclone_config,
        )
        return 0

    if args.once:
        run_backup_cycle(
            slot=args.slot,
            backend_dir=backend_dir,
            backup_root=backup_root,
            media_root=media_root,
            remote=remote,
            rclone_config=rclone_config,
        )
        return 0

    run_daemon_loop(
        backend_dir=backend_dir,
        backup_root=backup_root,
        media_root=media_root,
        remote=remote,
        rclone_config=rclone_config,
        catchup_interval_seconds=catchup_interval,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
