"""Tests for 6x Daily Cairo Backup Daemon, Non-Destructive rclone Sync & Deploy Configs."""

import ast
from datetime import date, datetime
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from unittest import mock
from zoneinfo import ZoneInfo

from django.conf import settings
from django.test import TestCase, override_settings

from core.settings import build_default_database_config, build_origin_settings

from .services_backup import (
    _build_pg_cli_args_and_env,
    create_db_backup,
    get_backup_center_status,
    read_last_remote_sync,
)
from .storage_r2 import PRIVATE_MEDIA_PREFIXES, PUBLIC_IMAGE_FOLDERS


REPO_ROOT = Path(settings.BASE_DIR).resolve().parent
DEPLOY_DIR = REPO_ROOT / 'deploy'
BACKUP_DAEMON_PATH = DEPLOY_DIR / 'backup' / 'backup_daemon.py'


def _load_backup_daemon_module():
    spec = importlib.util.spec_from_file_location('joneer_backup_daemon', str(BACKUP_DAEMON_PATH))
    if spec is None or spec.loader is None:
        raise RuntimeError(f'Unable to load backup_daemon module from {BACKUP_DAEMON_PATH}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BackupDaemonScheduleAndSyncTests(TestCase):
    def setUp(self):
        self.daemon = _load_backup_daemon_module()
        self.tmp_root = Path(tempfile.mkdtemp(prefix='joneer_daemon_test_'))
        self.backup_dir = self.tmp_root / 'backups'
        self.media_dir = self.tmp_root / 'media'
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        self.media_dir.mkdir(parents=True, exist_ok=True)
        self.rclone_conf = self.tmp_root / 'rclone.conf'
        self.rclone_conf.write_text('[gdrive]\ntype = drive\n', encoding='utf-8')
        # Sample media file + _trash file to verify media root exists
        (self.media_dir / 'models').mkdir(parents=True, exist_ok=True)
        (self.media_dir / 'models' / 'sample.jpg').write_bytes(b'jpeg-bytes')
        (self.media_dir / '_trash').mkdir(parents=True, exist_ok=True)
        (self.media_dir / '_trash' / 'archived.jpg').write_bytes(b'archived-bytes')

    def tearDown(self):
        shutil.rmtree(self.tmp_root, ignore_errors=True)

    # ------------------------------------------------------------------
    # 1. Africa/Cairo 6x Daily Schedule & DST Handling
    # ------------------------------------------------------------------
    def test_cairo_six_daily_slots_order_and_rollover(self):
        cairo_tz = ZoneInfo('Africa/Cairo')
        parsed = self.daemon.parse_slot_times()
        self.assertEqual(parsed, [(0, 0), (10, 0), (12, 0), (14, 0), (16, 0), (18, 0)])

        # Winter date (UTC+2)
        slots_winter = self.daemon.compute_cairo_slots_for_date(date(2026, 12, 22))
        self.assertEqual(len(slots_winter), 6)
        self.assertEqual(
            [(dt.hour, dt.minute, lbl) for dt, lbl in slots_winter],
            [
                (0, 0, 'slot_0000'),
                (10, 0, 'slot_1000'),
                (12, 0, 'slot_1200'),
                (14, 0, 'slot_1400'),
                (16, 0, 'slot_1600'),
                (18, 0, 'slot_1800'),
            ],
        )

        # Before 10:00 -> next is 10:00
        dt, lbl = self.daemon.compute_next_cairo_slot(datetime(2026, 12, 22, 9, 59, 59, tzinfo=cairo_tz))
        self.assertEqual((dt.hour, dt.minute, lbl), (10, 0, 'slot_1000'))

        # Exactly on 10:00 -> strictly next is 12:00
        dt, lbl = self.daemon.compute_next_cairo_slot(datetime(2026, 12, 22, 10, 0, 0, tzinfo=cairo_tz))
        self.assertEqual((dt.hour, dt.minute, lbl), (12, 0, 'slot_1200'))

        # After 18:00 -> rolls over to 00:00 next day
        dt, lbl = self.daemon.compute_next_cairo_slot(datetime(2026, 12, 22, 18, 30, 0, tzinfo=cairo_tz))
        self.assertEqual(dt.date(), date(2026, 12, 23))
        self.assertEqual((dt.hour, dt.minute, lbl), (0, 0, 'slot_0000'))

        # Summer DST date (Egypt DST = UTC+3)
        summer_dt, summer_lbl = self.daemon.compute_next_cairo_slot(
            datetime(2026, 6, 15, 13, 15, 0, tzinfo=cairo_tz)
        )
        self.assertEqual((summer_dt.hour, summer_dt.minute, summer_lbl), (14, 0, 'slot_1400'))
        self.assertEqual(summer_dt.utcoffset().total_seconds(), 3 * 3600)

    # ------------------------------------------------------------------
    # 2. Strictly Non-Destructive rclone Command Arguments
    # ------------------------------------------------------------------
    def test_rclone_commands_are_strictly_non_destructive_copy_with_backup_dir(self):
        cmds = self.daemon.build_rclone_commands(
            backup_root=self.backup_dir,
            media_root=self.media_dir,
            remote='gdrive:Joneer_ERP_Backups',
            stamp='2026-12-22_140000',
            rclone_bin='/usr/local/bin/rclone',
            rclone_config=self.rclone_conf,
        )
        self.assertEqual(len(cmds), 2)
        forbidden_subcommands = {'sync', 'delete', 'deletefile', 'purge', 'rmdirs', 'move', 'moveto'}
        for cmd in cmds:
            self.assertEqual(cmd[0], '/usr/local/bin/rclone')
            self.assertEqual(cmd[1], 'copy')
            self.assertIn('--backup-dir', cmd)
            self.assertNotIn(cmd[1], forbidden_subcommands)
            self.assertTrue(all(token not in forbidden_subcommands for token in cmd[:3]))
            self.assertIn('--contimeout', cmd)
            self.assertIn('--timeout', cmd)
            self.assertIn('--config', cmd)

        # Databases destination & archive
        self.assertEqual(cmds[0][2], str(self.backup_dir / 'db'))
        self.assertEqual(cmds[0][3], 'gdrive:Joneer_ERP_Backups/databases')
        self.assertEqual(cmds[0][5], 'gdrive:Joneer_ERP_Backups/archive/2026-12-22_140000/databases')

        # Media destination & archive (includes active media + _trash)
        self.assertEqual(cmds[1][2], str(self.media_dir))
        self.assertEqual(cmds[1][3], 'gdrive:Joneer_ERP_Backups/media')
        self.assertEqual(cmds[1][5], 'gdrive:Joneer_ERP_Backups/archive/2026-12-22_140000/media')

    # ------------------------------------------------------------------
    # 3. Online Sync -> Offline Outage -> Automatic Catch-Up Recovery
    # ------------------------------------------------------------------
    def test_backup_cycle_success_offline_outage_and_catchup_recovery(self):
        cairo_tz = ZoneInfo('Africa/Cairo')
        recorded_cmds = []

        def ok_runner(cmd, timeout=900):
            recorded_cmds.append(list(cmd))
            return subprocess.CompletedProcess(cmd, 0, stdout='ok', stderr='')

        def offline_runner(cmd, timeout=900):
            recorded_cmds.append(list(cmd))
            return subprocess.CompletedProcess(cmd, 1, stdout='', stderr='dial tcp: lookup www.googleapis.com: no such host')

        with override_settings(BACKUP_ROOT=self.backup_dir, MEDIA_ROOT=self.media_dir, STORAGE_BACKEND='local'):
            def real_local_db_backup(*, slot, backup_root):
                return create_db_backup(label=slot, output_dir=backup_root, subdir='db')

            # A. Healthy online cycle at 12:00 Cairo
            res_ok = self.daemon.run_backup_cycle(
                slot='slot_1200',
                backend_dir=Path(settings.BASE_DIR),
                backup_root=self.backup_dir,
                media_root=self.media_dir,
                remote='gdrive:Joneer_ERP_Backups',
                rclone_config=self.rclone_conf,
                rclone_bin='rclone',
                now=datetime(2026, 12, 22, 12, 0, 0, tzinfo=cairo_tz),
                db_backup_fn=real_local_db_backup,
                runner=ok_runner,
            )
            self.assertTrue(Path(res_ok['db_backup']['path']).is_file())
            self.assertEqual(res_ok['remote_sync']['status'], 'synced')
            self.assertFalse(res_ok['remote_sync']['pending_sync'])
            self.assertEqual(res_ok['remote_sync']['synced_at_cairo'], '2026-12-22 12:00')

            # Verify services_backup.py reads the exact telemetry cleanly
            telemetry = read_last_remote_sync(self.backup_dir)
            self.assertIsNotNone(telemetry)
            self.assertEqual(telemetry['status'], 'synced')
            self.assertEqual(telemetry['synced_at_cairo'], '2026-12-22 12:00')
            self.assertFalse(telemetry['pending_sync'])

            status_payload = get_backup_center_status(self.backup_dir)
            self.assertEqual(status_payload['last_remote_sync']['status'], 'synced')
            self.assertEqual(len(status_payload['snapshots']), 1)

            # B. Simulated ISP outage at 14:00 Cairo -> local DB snapshot MUST still succeed!
            res_offline = self.daemon.run_backup_cycle(
                slot='slot_1400',
                backend_dir=Path(settings.BASE_DIR),
                backup_root=self.backup_dir,
                media_root=self.media_dir,
                remote='gdrive:Joneer_ERP_Backups',
                rclone_config=self.rclone_conf,
                rclone_bin='rclone',
                now=datetime(2026, 12, 22, 14, 0, 0, tzinfo=cairo_tz),
                db_backup_fn=real_local_db_backup,
                runner=offline_runner,
            )
            self.assertTrue(Path(res_offline['db_backup']['path']).is_file())
            # Zero-deletion check: BOTH 12:00 and 14:00 local snapshots exist!
            self.assertEqual(len(get_backup_center_status(self.backup_dir)['snapshots']), 2)
            self.assertEqual(res_offline['remote_sync']['status'], 'offline_pending_retry')
            self.assertTrue(res_offline['remote_sync']['pending_sync'])
            # Previous successful sync timestamp is preserved for the UI
            self.assertEqual(res_offline['remote_sync']['synced_at_cairo'], '2026-12-22 12:00')
            self.assertEqual(res_offline['remote_sync']['retry_count'], 1)
            self.assertIn('no such host', res_offline['remote_sync']['last_error'])

            # C. Connectivity returns at 14:10 -> catch-up sync clears pending_sync WITHOUT duplicating DB dump
            catchup = self.daemon.run_catchup_sync_if_pending(
                backup_root=self.backup_dir,
                media_root=self.media_dir,
                remote='gdrive:Joneer_ERP_Backups',
                rclone_config=self.rclone_conf,
                rclone_bin='rclone',
                now=datetime(2026, 12, 22, 14, 10, 0, tzinfo=cairo_tz),
                runner=ok_runner,
            )
            self.assertIsNotNone(catchup)
            self.assertEqual(catchup['status'], 'synced')
            self.assertFalse(catchup['pending_sync'])
            self.assertEqual(catchup['synced_at_cairo'], '2026-12-22 14:10')
            self.assertEqual(catchup['retry_count'], 0)
            # Still exactly 2 local DB dumps (no duplicate dump during catch-up)
            self.assertEqual(len(get_backup_center_status(self.backup_dir)['snapshots']), 2)

            # D. Calling catch-up again when not pending is a clean no-op
            noop = self.daemon.run_catchup_sync_if_pending(
                backup_root=self.backup_dir,
                media_root=self.media_dir,
                remote='gdrive:Joneer_ERP_Backups',
                rclone_config=self.rclone_conf,
                rclone_bin='rclone',
                runner=ok_runner,
            )
            self.assertIsNone(noop)

    def test_unconfigured_rclone_records_not_configured_without_failing_local_backup(self):
        cairo_tz = ZoneInfo('Africa/Cairo')
        with override_settings(BACKUP_ROOT=self.backup_dir, MEDIA_ROOT=self.media_dir, STORAGE_BACKEND='local'):
            res = self.daemon.run_backup_cycle(
                slot='manual',
                backend_dir=Path(settings.BASE_DIR),
                backup_root=self.backup_dir,
                media_root=self.media_dir,
                remote='',
                rclone_config=self.tmp_root / 'missing_rclone.conf',
                now=datetime(2026, 12, 22, 16, 0, 0, tzinfo=cairo_tz),
                db_backup_fn=lambda *, slot, backup_root: create_db_backup(label=slot, output_dir=backup_root),
            )
            self.assertTrue(Path(res['db_backup']['path']).is_file())
            self.assertEqual(res['remote_sync']['status'], 'not_configured')
            self.assertFalse(res['remote_sync']['pending_sync'])
            stored = read_last_remote_sync(self.backup_dir)
            self.assertEqual(stored['status'], 'not_configured')


class DeployConfigStaticValidationTests(TestCase):
    """Static validation of Dockerfiles, Compose files, Nginx security rules, and shell scripts."""

    def test_nginx_config_enforces_private_media_denial_and_pwa_cache_rules(self):
        nginx_path = DEPLOY_DIR / 'nginx' / 'joneer.conf'
        self.assertTrue(nginx_path.is_file(), f'Missing {nginx_path}')
        content = nginx_path.read_text(encoding='utf-8')

        # Hybrid Coolify Traefik HTTPS + LAN HTTP proto mapping
        self.assertIn('map $http_x_forwarded_proto $proxy_x_forwarded_proto', content)
        self.assertIn('proxy_set_header X-Forwarded-Proto $proxy_x_forwarded_proto;', content)
        self.assertIn('client_max_body_size 50m;', content)

        # Private/archive media prefixes MUST be blocked with 403
        deny_blocks = re.findall(
            r'location\s+~\*\s+\^/media/\(\?:([^)]+)\)\(\?:/\|\$\)\s*\{[^}]*return\s+403;',
            content,
            flags=re.DOTALL,
        )
        self.assertTrue(deny_blocks, 'Expected explicit 403 deny regex for private /media/ prefixes')
        blocked_names = set(deny_blocks[0].split('|'))
        for prefix in PRIVATE_MEDIA_PREFIXES:
            folder_name = prefix.rstrip('/')
            self.assertIn(
                folder_name,
                blocked_names,
                f'Private media folder {folder_name!r} must be denied in deploy/nginx/joneer.conf',
            )

        # All PUBLIC_IMAGE_FOLDERS + thumbs must be explicitly allowlisted & fall back to @backend_media
        public_match = re.search(
            r'location\s+~\s+\^/media/\(\?:([^)]+)\)/\s*\{([^}]+)\}',
            content,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(public_match, 'Expected allowlisted public /media/ location block')
        allowed_names = set(public_match.group(1).split('|'))
        for folder in PUBLIC_IMAGE_FOLDERS:
            self.assertIn(folder, allowed_names, f'Public folder {folder!r} missing from Nginx allowlist')
        self.assertIn('thumbs', allowed_names)
        public_body = public_match.group(2)
        self.assertIn('root /data;', public_body)
        self.assertIn('sendfile on;', public_body)
        self.assertIn('try_files $uri @backend_media;', public_body)

        # Streaming backup download routes must disable proxy buffering with 600s timeouts
        for route in ('/api/settings/backups/stream/', '/api/settings/database-backup/'):
            m = re.search(
                rf'location\s+{re.escape(route)}\s*\{{([^}}]+)\}}',
                content,
                flags=re.DOTALL,
            )
            self.assertIsNotNone(m, f'Missing dedicated streaming location block for {route}')
            block = m.group(1)
            self.assertIn('proxy_buffering off;', block)
            self.assertIn('proxy_request_buffering off;', block)
            self.assertIn('proxy_read_timeout 600s;', block)

        # PWA & cache-control parity with vercel.json
        for no_cache_route in ('/manifest.webmanifest', '/sw.js', '/version.json', '/index.html'):
            m = re.search(
                rf'location\s+=\s+{re.escape(no_cache_route)}\s*\{{([^}}]+)\}}',
                content,
                flags=re.DOTALL,
            )
            self.assertIsNotNone(m, f'Missing exact location block for {no_cache_route}')
            self.assertIn('no-cache, no-store, must-revalidate', m.group(1))
        self.assertIn('proxy_pass http://joneer_backend/api/manifest.webmanifest;', content)
        self.assertIn('try_files $uri $uri/ /index.html;', content)

    def test_production_docker_compose_and_dockerfiles_structure(self):
        compose_path = REPO_ROOT / 'docker-compose.yml'
        self.assertTrue(compose_path.is_file())
        compose = compose_path.read_text(encoding='utf-8')

        for svc in ('db:', 'backend:', 'web:', 'backup:'):
            self.assertIn(f'  {svc}', compose)
        self.assertIn('postgres:17-alpine', compose)
        self.assertIn('shared_buffers=512MB', compose)
        self.assertIn('effective_cache_size=2GB', compose)
        self.assertIn('TZ: Africa/Cairo', compose)
        self.assertIn('restart: unless-stopped', compose)
        self.assertIn('joneer_media:/data/media:ro', compose)
        self.assertIn('JONEER_LAN_HTTP_PORT:-8088', compose)
        self.assertNotIn('JONEER_LAN_HTTP_PORT:-8085', compose)
        self.assertIn('COOKIE_SECURE: ${COOKIE_SECURE:-False}', compose)
        self.assertIn('SECURE_HSTS_SECONDS: ${SECURE_HSTS_SECONDS:-0}', compose)
        self.assertIn('http://127.0.0.1:8000/api/branding/', compose)
        self.assertIn('DRF_NUM_PROXIES', compose)
        self.assertIn('WEB_CONCURRENCY', compose)
        self.assertIn('GUNICORN_TIMEOUT', compose)
        # Do not interpolate raw POSTGRES_PASSWORD into DATABASE_URL
        self.assertNotIn('postgres://${POSTGRES_USER', compose)
        self.assertEqual(compose.count('DATABASE_URL: ${DATABASE_URL:-}'), 2)
        self.assertEqual(compose.count('POSTGRES_HOST: ${POSTGRES_HOST:-db}'), 2)
        self.assertEqual(compose.count('POSTGRES_PORT: ${POSTGRES_PORT:-5432}'), 2)
        self.assertEqual(compose.count('POSTGRES_DB: ${POSTGRES_DB:-joneer_erp}'), 3)
        self.assertEqual(compose.count('POSTGRES_USER: ${POSTGRES_USER:-joneer}'), 3)
        self.assertEqual(compose.count('POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-joneer_change_me}'), 3)

        env_example = (REPO_ROOT / '.env.example').read_text(encoding='utf-8')
        self.assertIn('JONEER_LAN_HTTP_PORT=8088', env_example)
        self.assertNotIn('JONEER_LAN_HTTP_PORT=8085', env_example)
        self.assertIn('ALLOWED_HOSTS=localhost,127.0.0.1,erp.example.com,192.168.1.111', env_example)
        self.assertIn('CORS_ALLOWED_ORIGINS=https://erp.example.com,http://192.168.1.111:8088', env_example)
        self.assertIn('COOKIE_SECURE=False', env_example)
        self.assertIn('SECURE_HSTS_SECONDS=0', env_example)

        backend_df = (REPO_ROOT / 'backend' / 'Dockerfile').read_text(encoding='utf-8')
        self.assertIn('python:3.11-slim-bookworm', backend_df)
        self.assertIn('postgresql-client-17', backend_df)
        self.assertIn('TZ=Africa/Cairo', backend_df)

        web_df = (REPO_ROOT / 'Dockerfile.web').read_text(encoding='utf-8')
        self.assertIn('node:20-alpine', web_df)
        self.assertIn('nginx:1.27-alpine', web_df)
        self.assertIn('ARG SOURCE_COMMIT', web_df)
        self.assertIn('ARG VITE_API_URL="/api"', web_df)

        # Verify zero destructive rclone commands exist in executable code across deploy/backup/
        for fpath in (DEPLOY_DIR / 'backup').rglob('*'):
            if not fpath.is_file():
                continue
            txt = fpath.read_text(encoding='utf-8')
            if fpath.suffix == '.py':
                tree = ast.parse(txt, filename=str(fpath))
                for node in ast.walk(tree):
                    if isinstance(node, ast.List):
                        str_items = [
                            elt.value for elt in node.elts
                            if isinstance(elt, ast.Constant) and isinstance(elt.value, str)
                        ]
                        if any('rclone' in item for item in str_items):
                            self.assertFalse(
                                any(bad in str_items for bad in ('sync', 'delete', 'deletefile', 'purge', 'rmdirs')),
                                f'Destructive rclone args in {fpath}: {str_items}',
                            )
            else:
                non_comment = '\n'.join(
                    ln for ln in txt.splitlines() if not ln.lstrip().startswith('#')
                )
                self.assertNotRegex(
                    non_comment,
                    r'rclone\s+(?:sync|delete|deletefile|purge|rmdirs)\b',
                    f'Destructive rclone command detected in {fpath}',
                )

    def test_companion_docker_compose_and_arabic_guide_exist(self):
        comp_path = DEPLOY_DIR / 'companion' / 'docker-compose.companion.yml'
        env_example_path = DEPLOY_DIR / 'companion' / '.env.companion.example'
        guide_path = REPO_ROOT / 'SELF_HOSTING_GUIDE_AR.md'

        self.assertTrue(comp_path.is_file())
        self.assertTrue(env_example_path.is_file())
        self.assertTrue(guide_path.is_file())

        comp = comp_path.read_text(encoding='utf-8')
        self.assertIn('drakkan/sftpgo:v2.6', comp)
        self.assertIn('adguard/adguardhome:latest', comp)
        self.assertIn('favonia/cloudflare-ddns:latest', comp)
        self.assertIn('53:53/tcp', comp)
        self.assertIn('53:53/udp', comp)
        self.assertIn('profiles:', comp)
        self.assertIn('- ddns', comp)

        guide = guide_path.read_text(encoding='utf-8')
        for marker in (
            'Ubuntu Server 24.04',
            'TP-Link Archer VR2100',
            'Coolify',
            'pull_cloud_to_factory.sh',
            'rclone authorize "drive"',
            'SFTPGo',
            'AdGuard Home',
            'Private DNS',
        ):
            self.assertIn(marker, guide)

    def test_vite_config_supports_coolify_and_vercel_build_ids(self):
        vite_cfg = (REPO_ROOT / 'vite.config.ts').read_text(encoding='utf-8')
        for env_key in (
            'SOURCE_COMMIT',
            'COOLIFY_GIT_COMMIT_SHA',
            'VITE_GIT_COMMIT_SHA',
            'VERCEL_GIT_COMMIT_SHA',
        ):
            self.assertIn(env_key, vite_cfg)

    def test_shell_scripts_pass_bash_syntax_check(self):
        bash_bin = shutil.which('bash')
        if not bash_bin:
            self.skipTest('bash executable not available')
        scripts = [
            DEPLOY_DIR / 'backend' / 'entrypoint.sh',
            DEPLOY_DIR / 'backup' / 'run_backup_once.sh',
            REPO_ROOT / 'scripts' / 'pull_cloud_to_factory.sh',
        ]
        for script_path in scripts:
            self.assertTrue(script_path.is_file(), f'Missing shell script: {script_path}')
            proc = subprocess.run(
                [bash_bin, '-n', str(script_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(
                proc.returncode,
                0,
                f'bash -n failed for {script_path}: {proc.stderr}',
            )

    def test_postgres_env_database_config_supports_special_password_chars(self):
        special_pw = 'p@ss#w/o%rd?2026:!'
        cfg = build_default_database_config(
            env={
                'DATABASE_URL': '',
                'POSTGRES_DB': 'joneer_erp',
                'POSTGRES_USER': 'joneer',
                'POSTGRES_PASSWORD': special_pw,
            }
        )
        self.assertEqual(cfg['ENGINE'], 'django.db.backends.postgresql')
        self.assertEqual(cfg['NAME'], 'joneer_erp')
        self.assertEqual(cfg['USER'], 'joneer')
        self.assertEqual(cfg['PASSWORD'], special_pw)
        self.assertEqual(cfg['HOST'], 'db')
        self.assertEqual(cfg['PORT'], '5432')
        self.assertEqual(cfg['CONN_MAX_AGE'], 600)
        self.assertTrue(cfg['CONN_HEALTH_CHECKS'])

        custom_cfg = build_default_database_config(
            env={
                'POSTGRES_HOST': '127.0.0.1',
                'POSTGRES_PORT': '5433',
                'POSTGRES_DB': 'factory_db',
                'POSTGRES_USER': 'factory_user',
                'POSTGRES_PASSWORD': special_pw,
                'DB_CONN_MAX_AGE': '120',
            }
        )
        self.assertEqual(custom_cfg['HOST'], '127.0.0.1')
        self.assertEqual(custom_cfg['PORT'], '5433')
        self.assertEqual(custom_cfg['CONN_MAX_AGE'], 120)

        explicit_cfg = build_default_database_config(
            env={
                'DATABASE_URL': 'postgres://u:p@db-explicit:5432/explicit_db',
                'POSTGRES_DB': 'ignored_db',
                'POSTGRES_USER': 'ignored_user',
                'POSTGRES_PASSWORD': 'ignored_password',
            }
        )
        self.assertEqual(explicit_cfg['HOST'], 'db-explicit')
        self.assertEqual(explicit_cfg['NAME'], 'explicit_db')

        sqlite_cfg = build_default_database_config(env={})
        self.assertEqual(sqlite_cfg['ENGINE'], 'django.db.backends.sqlite3')

    def test_csrf_trusted_origins_accepts_cors_origins_with_ports_and_https(self):
        cors, csrf = build_origin_settings(
            env={
                'CORS_ALLOWED_ORIGINS': 'https://erp.example.com/, http://192.168.1.111:8088',
                'CSRF_TRUSTED_ORIGINS': 'https://tunnel.example.com/',
            },
            debug=False,
        )
        self.assertEqual(cors, ['https://erp.example.com', 'http://192.168.1.111:8088'])
        self.assertEqual(
            csrf,
            ['https://erp.example.com', 'http://192.168.1.111:8088', 'https://tunnel.example.com'],
        )

    def test_pg_cli_helper_and_scripts_support_pg_env_without_database_url(self):
        special_pw = 'x@y#z/1%2?3'
        with mock.patch.dict(
            settings.DATABASES,
            {
                'default': {
                    'ENGINE': 'django.db.backends.postgresql',
                    'NAME': 'joneer_erp',
                    'USER': 'joneer',
                    'PASSWORD': special_pw,
                    'HOST': 'db',
                    'PORT': '5432',
                }
            },
            clear=False,
        ):
            args, env = _build_pg_cli_args_and_env()
            self.assertEqual(args, ['-h', 'db', '-p', '5432', '-U', 'joneer', '-d', 'joneer_erp'])
            self.assertEqual(env['PGPASSWORD'], special_pw)
            self.assertEqual(env['PGHOST'], 'db')
            self.assertEqual(env['PGPORT'], '5432')
            self.assertEqual(env['PGUSER'], 'joneer')
            self.assertEqual(env['PGDATABASE'], 'joneer_erp')

        # Fallback to POSTGRES_* / PG* env when DATABASES['default'] is SQLite and DATABASE_URL is empty
        with mock.patch.dict(
            os.environ,
            {
                'DATABASE_URL': '',
                'POSTGRES_HOST': 'db',
                'POSTGRES_PORT': '5432',
                'POSTGRES_DB': 'joneer_erp',
                'POSTGRES_USER': 'joneer',
                'POSTGRES_PASSWORD': special_pw,
            },
            clear=False,
        ):
            args, env = _build_pg_cli_args_and_env()
            self.assertEqual(args, ['-h', 'db', '-p', '5432', '-U', 'joneer', '-d', 'joneer_erp'])
            self.assertEqual(env['PGPASSWORD'], special_pw)

        entrypoint_txt = (DEPLOY_DIR / 'backend' / 'entrypoint.sh').read_text(encoding='utf-8')
        self.assertIn('POSTGRES_PASSWORD', entrypoint_txt)
        self.assertIn('PGPASSWORD', entrypoint_txt)

        pull_txt = (REPO_ROOT / 'scripts' / 'pull_cloud_to_factory.sh').read_text(encoding='utf-8')
        self.assertIn('PGPASSWORD="${TARGET_PGPASSWORD}"', pull_txt)
        self.assertIn('PGHOST="${TARGET_PGHOST}"', pull_txt)
