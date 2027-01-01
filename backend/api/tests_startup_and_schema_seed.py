import inspect
import time
from unittest import mock

from django.db import OperationalError, connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from .models import (
    Accessory,
    AccessoryTransaction,
    ModelAccessory,
    ModelItem,
    Role,
    SystemSetting,
    UserProfile,
)
from .models_tasks import DelegatedTask, DelegatedTaskAssignee, DelegatedTaskModelLink
from .services_schema_seed import (
    SCHEMA_SELF_HEAL_STAMP_KEY,
    SCHEMA_SELF_HEAL_VERSION,
    _exec_ddl_guarded,
    _should_skip_background_self_heal,
    backfill_delegated_task_relations_once,
    backfill_issued_accessories_once,
    ensure_initial_seed,
    ensure_packaging_material_categories,
    ensure_schema_columns,
    reset_initial_seed_cache,
    reset_schema_ensured_cache,
    schedule_startup_schema_self_heal,
)


class StartupAndSchemaSeedOptimizationTests(TestCase):
    def setUp(self):
        reset_schema_ensured_cache()
        SystemSetting.objects.filter(key=SCHEMA_SELF_HEAL_STAMP_KEY).delete()

    def tearDown(self):
        reset_schema_ensured_cache()

    def test_first_run_writes_version_stamp_and_second_run_hits_fast_path(self):
        # First run on an unstamped DB: uses bulk 2-query introspection + writes 0072_v2 stamp.
        with CaptureQueriesContext(connection) as first_ctx:
            ensure_schema_columns()

        stamp = SystemSetting.objects.filter(key=SCHEMA_SELF_HEAL_STAMP_KEY).first()
        self.assertIsNotNone(stamp)
        self.assertEqual(stamp.value, {'version': SCHEMA_SELF_HEAL_VERSION})
        # Bulk introspection + backfills + stamp write should stay tiny (far below legacy 54+ queries).
        self.assertLessEqual(len(first_ctx), 15)

        # Simulate a fresh Gunicorn worker restart: clear in-memory flag, keep DB stamp.
        reset_schema_ensured_cache()
        t0 = time.perf_counter()
        with CaptureQueriesContext(connection) as second_ctx:
            ensure_schema_columns()
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        self.assertLessEqual(len(second_ctx), 2)
        self.assertLess(elapsed_ms, 20.0)

        # Third call in the same worker process hits in-memory memoization (0 SQL queries).
        with CaptureQueriesContext(connection) as third_ctx:
            ensure_schema_columns()
        self.assertEqual(len(third_ctx), 0)

    def test_ensure_initial_seed_memoizes_per_worker_zero_sql_queries(self):
        reset_initial_seed_cache()
        # Simulate non-atomic production Gunicorn request path so in-memory memoization engages.
        with mock.patch('api.services_schema_seed._can_memoize_seed_in_memory', return_value=True):
            ensure_initial_seed()
            ensure_packaging_material_categories()
            with CaptureQueriesContext(connection) as repeat_ctx:
                ensure_initial_seed()
                ensure_packaging_material_categories()
            self.assertEqual(
                len(repeat_ctx),
                0,
                f'Expected 0 SQL queries on repeated ensure_initial_seed/packaging calls, got {len(repeat_ctx)}',
            )
        reset_initial_seed_cache()

    def test_exec_ddl_guarded_sets_postgres_timeouts_and_handles_lock_timeout(self):
        executed = []

        class _FakeCursor:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def execute(self, sql):
                executed.append(sql)

        class _FakeConn:
            vendor = 'postgresql'
            alias = 'default'

            def cursor(self):
                return _FakeCursor()

        with mock.patch('api.services_schema_seed.transaction.atomic') as mock_atomic:
            mock_atomic.return_value.__enter__.return_value = None
            mock_atomic.return_value.__exit__.return_value = False
            ok = _exec_ddl_guarded(_FakeConn(), 'ALTER TABLE api_role ADD COLUMN x boolean;', label='test')

        self.assertTrue(ok)
        self.assertEqual(
            executed,
            [
                "SET LOCAL lock_timeout = '3s';",
                "SET LOCAL statement_timeout = '15s';",
                'ALTER TABLE api_role ADD COLUMN x boolean;',
            ],
        )

        # Simulate PostgreSQL lock timeout error -> returns False cleanly without raising.
        class _LockTimeoutCursor(_FakeCursor):
            def execute(self, sql):
                if sql.startswith('ALTER TABLE'):
                    raise OperationalError('canceling statement due to lock timeout')

        class _LockTimeoutConn(_FakeConn):
            def cursor(self):
                return _LockTimeoutCursor()

        with mock.patch('api.services_schema_seed.transaction.atomic') as mock_atomic:
            mock_atomic.return_value.__enter__.return_value = None
            mock_atomic.return_value.__exit__.return_value = False
            ok_fail = _exec_ddl_guarded(_LockTimeoutConn(), 'ALTER TABLE api_role ADD COLUMN x boolean;', label='lock')

        self.assertFalse(ok_fail)

    def test_postgres_snapshot_issues_zero_ddl_when_schema_already_current(self):
        # Build a realistic complete PG snapshot where all widened columns are already >= 100,
        # HR columns are already nullable, indexes exist, and no legacy unique constraint exists.
        tables, columns, indexes, _ = (
            set(),
            {},
            {
                'api_modelaccessory_source_group_id_idx',
                'api_appnotification_is_dismissed_idx',
                'api_personaltask_reminded_at_idx',
            },
            [],
        )
        # Seed snapshot from actual SQLite schema (all migrated tables & columns exist),
        # then enrich PG-specific metadata (max_len=100, is_nullable=True).
        from .services_schema_seed import _load_schema_snapshot

        real_tables, real_cols, real_indexes, _ = _load_schema_snapshot(connection)
        tables.update(real_tables)
        for tbl, cmap in real_cols.items():
            columns[tbl] = {
                cname: {'max_len': 100, 'is_nullable': True}
                for cname in cmap
            }
        indexes.update(real_indexes)

        ddl_calls = []

        def _record_ddl(conn, sql, label=''):
            ddl_calls.append((label, sql))
            return True

        with mock.patch('api.services_schema_seed._load_schema_snapshot', return_value=(tables, columns, indexes, [])), \
             mock.patch('api.services_schema_seed._exec_ddl_guarded', side_effect=_record_ddl), \
             mock.patch.object(connection, 'vendor', 'postgresql'):
            ensure_schema_columns(force=True)

        self.assertEqual(
            ddl_calls,
            [],
            f'Expected ZERO DDL on already-migrated PostgreSQL schema, got: {ddl_calls}',
        )

    def test_postgres_ddl_failure_prevents_premature_stamp(self):
        from .services_schema_seed import _load_schema_snapshot

        real_tables, real_cols, real_indexes, _ = _load_schema_snapshot(connection)
        # Pretend api_finishingrecord.part_type is still narrow (varchar(20)) and hits a lock timeout.
        fake_cols = {
            tbl: {cname: {'max_len': 100, 'is_nullable': True} for cname in cmap}
            for tbl, cmap in real_cols.items()
        }
        fake_cols['api_finishingrecord']['part_type'] = {'max_len': 20, 'is_nullable': False}
        fake_indexes = set(real_indexes) | {
            'api_modelaccessory_source_group_id_idx',
            'api_appnotification_is_dismissed_idx',
            'api_personaltask_reminded_at_idx',
        }

        with mock.patch('api.services_schema_seed._load_schema_snapshot', return_value=(set(real_tables), fake_cols, fake_indexes, [])), \
             mock.patch('api.services_schema_seed._exec_ddl_guarded', return_value=False), \
             mock.patch.object(connection, 'vendor', 'postgresql'):
            ensure_schema_columns(force=True)

        self.assertFalse(
            SystemSetting.objects.filter(key=SCHEMA_SELF_HEAL_STAMP_KEY).exists(),
            'Stamp must NOT be written when a guarded DDL statement timed out/failed.',
        )

    def test_background_self_heal_skipped_during_management_commands(self):
        for cmd in ('test', 'makemigrations', 'collectstatic', 'migrate'):
            with mock.patch('sys.argv', ['manage.py', cmd]):
                self.assertTrue(_should_skip_background_self_heal())
                self.assertFalse(schedule_startup_schema_self_heal())

    def test_wsgi_module_has_no_blocking_migrate_or_advisory_lock(self):
        import core.wsgi as wsgi_mod

        src = inspect.getsource(wsgi_mod)
        self.assertNotIn("call_command('migrate'", src)
        self.assertNotIn('pg_advisory_lock', src)
        self.assertTrue(callable(wsgi_mod.application))

    def test_batched_backfills_work_correctly(self):
        # 1. Backfill issued accessories (zero N+1)
        SystemSetting.objects.filter(key='accessory_issue_backfill_v1').delete()
        acc = Accessory.objects.create(client_id='acc-bf-1', name='زر اختبار', current_stock=100)
        model = ModelItem.objects.create(model_code='BF-100', status='في المكن')
        m_acc = ModelAccessory.objects.create(
            model=model,
            accessory_id_ref='acc-bf-1',
            accessory_name='زر اختبار',
            planned_quantity=25,
            is_issued=False,
        )
        AccessoryTransaction.objects.create(
            accessory=acc,
            operation='deduct',
            amount=25,
            model_code_ref='bf-100',
        )
        backfill_issued_accessories_once()
        m_acc.refresh_from_db()
        self.assertTrue(m_acc.is_issued)
        self.assertEqual(m_acc.issued_quantity, 25.0)

        # 2. Backfill delegated task relations (zero N+1)
        SystemSetting.objects.filter(key='delegated_task_relations_backfill_v1').delete()
        role = Role.objects.create(name='دور اختبار')
        user = UserProfile.objects.create(
            client_id='usr-bf-1',
            username='bf_user',
            real_name='موظف اختبار',
            role=role,
            is_active=True,
        )
        task = DelegatedTask.objects.create(
            title='مهمة اختبار',
            assignee=user,
            assignee_key='usr-bf-1',
            assignee_name='موظف اختبار',
            linked_model=model,
            assignees_meta=[],
        )
        backfill_delegated_task_relations_once()
        task.refresh_from_db()
        self.assertTrue(DelegatedTaskAssignee.objects.filter(task=task, user_key='usr-bf-1').exists())
        self.assertTrue(DelegatedTaskModelLink.objects.filter(task=task, model_item=model).exists())
        self.assertEqual(len(task.assignees_meta), 1)
