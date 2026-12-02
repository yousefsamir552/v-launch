"""
أدوات استيراد الموظفين بالجملة (Excel .xlsx / CSV) وتوليد قالب الاستيراد.

- توليد قالب Excel (.xlsx) منسق من اليمين لليسار (RTL) بأرقام إنجليزية (0123456789)
  مع قوائم منسدلة (Data Validation) للوظائف، نطاق الرؤية والتحكم، وطريقة تطبيق القواعد.
- قراءة شيتات الموظفين بصيغة .xlsx أو .csv (UTF-8 / UTF-8-BOM / Windows-1256)
  وتحويل الأرقام العربية والفارسية (٠-٩ / ۰-۹) تلقائياً إلى أرقام إنجليزية (0-9).
- احتساب الحقول الناقصة للموظف (missing_fields) مع احترام صلاحية الرواتب.
"""

import csv
import io
import math
import re
import zipfile
from datetime import date, datetime, timedelta

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from .models import (
    DEFAULT_RANK_LEVEL,
    HR_RULE_APPLICATION_CHOICES,
    RANK_LEVEL_CHOICES,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    RANK_LEVEL_TWO,
    RANK_SUDO,
)

# ---------------------------------------------------------------------------
# توحيد الأرقام الإنجليزية وتطبيع النصوص
# ---------------------------------------------------------------------------

_DIGIT_TRANSLATION = str.maketrans({
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٫': '.',
})

_EXCEL_EPOCH = date(1899, 12, 30)

EMPLOYEE_SHEET_NAME = 'الموظفين'
INSTRUCTIONS_SHEET_NAME = 'تعليمات'
LISTS_SHEET_NAME = 'Lists'

EXAMPLE_ROW_NAME = 'مثال إرشادي - أحمد محمد (يُحذف أو يُتجاهل تلقائياً)'

EMPLOYEE_TEMPLATE_HEADERS = [
    'اسم الموظف',
    'كود البصمة',
    'الوظيفة / القسم',
    'المرتب الشهري',
    'نطاق الرؤية والتحكم',
    'طريقة تطبيق التأخير والخصم',
    'تاريخ التعيين',
    'تاريخ ترك العمل',
]

# تعريف أعمدة القالب بمفاتيحها وعرضها لتوليد الأعمدة ديناميكياً حسب مستوى المستخدم وصلاحية الرواتب
_TEMPLATE_COLUMN_DEFS = {
    'name': ('اسم الموظف', 32),
    'biometric_code': ('كود البصمة', 18),
    'job': ('الوظيفة / القسم', 30),
    'monthly_salary': ('المرتب الشهري', 18),
    'rank_level': ('نطاق الرؤية والتحكم', 28),
    'rule_application_mode': ('طريقة تطبيق التأخير والخصم', 34),
    'hire_date': ('تاريخ التعيين', 18),
    'termination_date': ('تاريخ ترك العمل', 18),
}

_RANK_LABELS_DICT = dict(RANK_LEVEL_CHOICES)
_RULE_MODE_LABELS = [label for _, label in HR_RULE_APPLICATION_CHOICES]

_HEADER_ALIASES = {
    'name': [
        'اسم الموظف', 'اسم العامل', 'الاسم', 'الموظف', 'الاسم بالكامل',
        'name', 'employee name', 'employee_name', 'full name',
    ],
    'biometric_code': [
        'كود البصمة', 'كود البصمة id', 'كود الموظف', 'كود الموظف / id البصمة',
        'رقم البصمة', 'كود العامل', 'id البصمة', 'معرف البصمة',
        'biometric code', 'biometric_code', 'employee code', 'employee_code',
        'employee id', 'code', 'id',
    ],
    'job': [
        'الوظيفة / القسم', 'الوظيفة/القسم', 'الوظيفة', 'المسمى الوظيفي',
        'الوظيفه / القسم', 'الوظيفه', 'job', 'job title', 'job_title',
        'job / department', 'job_department',
    ],
    'monthly_salary': [
        'المرتب الشهري', 'المرتب الشهري (اختياري)', 'المرتب', 'الراتب',
        'الراتب الشهري', 'المرتب الشهري (ج.م)',
        'monthly salary', 'monthly_salary', 'salary',
    ],
    'rank_level': [
        'نطاق الرؤية والتحكم', 'نطاق الرؤية', 'نطاق الرؤيه والتحكم',
        'الرتبة', 'الرتبة الهرمية', 'المستوى', 'المستوى الهرمي',
        'rank level', 'rank_level', 'rank',
    ],
    'rule_application_mode': [
        'طريقة تطبيق التأخير والخصم', 'طريقة تطبيق قواعد التأخير والخصم',
        'طريقة تطبيق القواعد', 'تطبيق القواعد', 'طريقة الخصم',
        'rule application mode', 'rule_application_mode', 'rule mode',
    ],
    'hire_date': [
        'تاريخ التعيين', 'تاريخ التعيين / بداية العمل', 'بداية العمل',
        'تاريخ التعيين (yyyy-mm-dd)', 'hire date', 'hire_date', 'start date',
    ],
    'termination_date': [
        'تاريخ ترك العمل', 'تاريخ الانتهاء', 'نهاية العمل',
        'تاريخ ترك العمل (yyyy-mm-dd)', 'termination date', 'termination_date', 'end date',
    ],
    'phone': ['الهاتف', 'رقم الهاتف', 'الموبايل', 'phone', 'mobile'],
    'national_id': ['الرقم القومي', 'الهوية', 'national id', 'national_id'],
    'notes': ['ملاحظات', 'notes', 'note'],
}


def to_latin_digits(value) -> str:
    """تحويل الأرقام العربية (٠-٩) والفارسية (۰-۹) إلى أرقام إنجليزية (0-9)."""
    if value is None:
        return ''
    text = str(value)
    text = text.replace('\ufeff', '').replace('\u200f', '').replace('\u200e', '')
    return text.translate(_DIGIT_TRANSLATION)


def normalize_lookup_key(value) -> str:
    """تطبيع النص للمطابقة الموثوقة (عربي / إنجليزي)."""
    text = to_latin_digits(value).strip().lower()
    text = text.replace('أ', 'ا').replace('إ', 'ا').replace('آ', 'ا')
    text = text.replace('ة', 'ه').replace('ى', 'ي')
    text = re.sub(r'[_\-/\(\)\[\]\.:،,]+', ' ', text)
    text = re.sub(r'\s+', ' ', text)
    return text.strip()


_HEADER_LOOKUP = {}
for _col_key, _aliases in _HEADER_ALIASES.items():
    for _alias in _aliases:
        _HEADER_LOOKUP[normalize_lookup_key(_alias)] = _col_key


# ---------------------------------------------------------------------------
# احتساب الحقول الناقصة للموظف
# ---------------------------------------------------------------------------

def compute_employee_missing_fields(instance, include_salary: bool = True) -> list:
    """
    حساب قائمة الحقول الناقصة للموظف:
    - job: ناقص إذا لم تُحدد وظيفة/قسم للموظف.
    - biometric_code: ناقص إذا كان كود البصمة فارغاً.
    - monthly_salary: ناقص إذا كان <= 0 (فقط لمن يملك صلاحية المرتبات).
    """
    missing = []
    if not getattr(instance, 'job_id', None):
        missing.append('job')
    if not (getattr(instance, 'employee_code', None) or '').strip():
        missing.append('biometric_code')
    if include_salary:
        try:
            salary_val = float(getattr(instance, 'monthly_salary', 0) or 0)
        except (TypeError, ValueError):
            salary_val = 0.0
        if salary_val <= 0:
            missing.append('monthly_salary')
    return missing


# ---------------------------------------------------------------------------
# توليد قالب Excel (.xlsx)
# ---------------------------------------------------------------------------

def format_job_option_label(job) -> str:
    """صياغة اسم الوظيفة والقسم داخل القائمة المنسدلة في قالب Excel."""
    title = (getattr(job, 'title', '') or '').strip()
    dept = (getattr(job, 'department_label', '') or '').strip()
    if title and dept:
        return f'{title} - {dept}'
    return title or dept


def allowed_import_rank_levels(viewer_rank: int) -> list:
    """
    المستويات المسموح بإظهارها في قالب الاستيراد ومنحها أثناء الرفع حسب مستوى المستخدم الحالي:
    - المستوى الثالث (3): لا يرى أي مستويات نهائياً (قائمة فارغة؛ كل موظف يُحفظ بالمستوى الثالث فقط).
    - المستوى الثاني (2): المستوى الثاني والثالث فقط (ممنوع تماماً ذكر أو منح المستوى الأول).
    - المستوى الأول (1) أو Sudo (0): المستويات الثلاثة (الأول / الثاني / الثالث).
    """
    if viewer_rank in (RANK_SUDO, RANK_LEVEL_ONE):
        return [RANK_LEVEL_ONE, RANK_LEVEL_TWO, RANK_LEVEL_THREE]
    if viewer_rank == RANK_LEVEL_TWO:
        return [RANK_LEVEL_TWO, RANK_LEVEL_THREE]
    return []


def _sanitize_excel_cell(value):
    """يحمي خلايا إكسيل من حقن المعادلات (Excel Formula Injection)."""
    if not isinstance(value, str):
        return value
    if value and value[0] in ('=', '+', '-', '@', '\t', '\r'):
        return f"'{value}"
    return value


def build_employee_import_template_xlsx(
    jobs,
    viewer_rank: int = RANK_LEVEL_THREE,
    include_salary: bool = True,
) -> bytes:
    """
    إنشاء ملف Excel (.xlsx) منسق ونظيف من اليمين لليسار (RTL) لاستيراد الموظفين بالجملة.
    - يستخدم ورقة قوائم إنجليزية مخفية باسم ``Lists`` مع صيغة ``='Lists'!$A$2:$A$N``
      و``showDropDown=False`` لضمان عمل القوائم المنسدلة 100% في Google Sheets وExcel وNumbers.
    - يخفي عمود «نطاق الرؤية والتحكم» وأي ذكر للمستويات تماماً عن مستخدمي المستوى الثالث،
      ويخفي «المستوى الأول» تماماً عن مستخدمي المستوى الثاني.
    - يخفي عمود «المرتب الشهري» لمن لا يملك صلاحية تعديل المرتبات.
    """
    wb = Workbook()

    # ----- 1) ورقة «الموظفين» -----
    ws = wb.active
    ws.title = EMPLOYEE_SHEET_NAME
    ws.views.sheetView[0].rightToLeft = True
    ws.freeze_panes = 'A2'

    # ----- 2) ورقة «تعليمات» -----
    ws_help = wb.create_sheet(title=INSTRUCTIONS_SHEET_NAME)
    ws_help.views.sheetView[0].rightToLeft = True

    # ----- 3) ورقة مخفية «Lists» باسم إنجليزي قياسي وحالة hidden عادية -----
    ws_lists = wb.create_sheet(title=LISTS_SHEET_NAME)
    ws_lists.sheet_state = 'hidden'

    allowed_ranks = allowed_import_rank_levels(viewer_rank)
    show_rank_column = len(allowed_ranks) > 0
    rank_labels = [
        _RANK_LABELS_DICT.get(r, f'المستوى {r}')
        for r in allowed_ranks
    ]
    default_rank_label = _RANK_LABELS_DICT.get(DEFAULT_RANK_LEVEL, 'المستوى الثالث - عام')

    job_labels = [format_job_option_label(j) for j in jobs if format_job_option_label(j)]

    # تعبئة ورقة Lists بدءاً من الصف 2 (الصف 1 عناوين إنجليزية بسيطة)
    ws_lists.cell(row=1, column=1, value='Jobs')
    for idx, label in enumerate(job_labels, start=2):
        ws_lists.cell(row=idx, column=1, value=_sanitize_excel_cell(label))

    ws_lists.cell(row=1, column=2, value='RuleModes')
    for idx, label in enumerate(_RULE_MODE_LABELS, start=2):
        ws_lists.cell(row=idx, column=2, value=_sanitize_excel_cell(label))

    # عمود المستويات يُكتب في Lists فقط إذا كان المستخدم مخوّلاً برؤية المستويات (ممنوع للمستوى الثالث)
    if show_rank_column:
        ws_lists.cell(row=1, column=3, value='Ranks')
        for idx, label in enumerate(rank_labels, start=2):
            ws_lists.cell(row=idx, column=3, value=_sanitize_excel_cell(label))

    # تحديد الأعمدة الفعلية لورقة «الموظفين» حسب الصلاحيات ومستوى الرؤية
    active_col_keys = ['name', 'biometric_code', 'job']
    if include_salary:
        active_col_keys.append('monthly_salary')
    if show_rank_column:
        active_col_keys.append('rank_level')
    active_col_keys.extend(['rule_application_mode', 'hire_date', 'termination_date'])

    col_index_by_key = {key: idx for idx, key in enumerate(active_col_keys, start=1)}

    # أنماط الخلايا
    header_fill = PatternFill(start_color='4F46E5', end_color='4F46E5', fill_type='solid')
    header_font = Font(name='Arial', size=11, bold=True, color='FFFFFF')
    example_fill = PatternFill(start_color='EEF2FF', end_color='EEF2FF', fill_type='solid')
    example_font = Font(name='Arial', size=10, italic=True, color='4338CA')
    data_font = Font(name='Arial', size=10, color='0F172A')
    thin_side = Side(style='thin', color='CBD5E1')
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    ws.row_dimensions[1].height = 30
    for col_idx, col_key in enumerate(active_col_keys, start=1):
        header_text, col_width = _TEMPLATE_COLUMN_DEFS[col_key]
        cell = ws.cell(row=1, column=col_idx, value=header_text)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        cell.border = cell_border
        ws.column_dimensions[get_column_letter(col_idx)].width = col_width

    # صف المثال الإرشادي في السطر الثاني (يتم تجاهله تلقائياً عند الرفع)
    example_job = _sanitize_excel_cell(job_labels[0] if job_labels else 'عامل خياطة - الخياطة')
    example_map = {
        'name': EXAMPLE_ROW_NAME,
        'biometric_code': '1001',
        'job': example_job,
        'monthly_salary': 5000,
        'rank_level': default_rank_label,
        'rule_application_mode': _RULE_MODE_LABELS[0],
        'hire_date': '2026-01-01',
        'termination_date': '',
    }
    ws.row_dimensions[2].height = 24
    for col_idx, col_key in enumerate(active_col_keys, start=1):
        cell = ws.cell(row=2, column=col_idx, value=example_map[col_key])
        cell.fill = example_fill
        cell.font = example_font
        cell.border = cell_border
        cell.alignment = Alignment(horizontal='center' if col_key != 'name' else 'right', vertical='center')

    # تنسيق صفوف الإدخال (الصفوف 2 إلى 500) مع أرقام إنجليزية
    max_data_row = 500
    total_cols = len(active_col_keys)
    code_col = col_index_by_key.get('biometric_code')
    salary_col = col_index_by_key.get('monthly_salary')
    hire_col = col_index_by_key.get('hire_date')
    term_col = col_index_by_key.get('termination_date')

    for row_idx in range(2, max_data_row + 1):
        if code_col:
            ws.cell(row=row_idx, column=code_col).number_format = '@'
        if salary_col:
            ws.cell(row=row_idx, column=salary_col).number_format = '#,##0.00'
        if hire_col:
            ws.cell(row=row_idx, column=hire_col).number_format = 'yyyy-mm-dd'
        if term_col:
            ws.cell(row=row_idx, column=term_col).number_format = 'yyyy-mm-dd'
        if row_idx > 2:
            for col_idx in range(1, total_cols + 1):
                ws.cell(row=row_idx, column=col_idx).font = data_font

    # قوائم Data Validation متوافقة 100% مع Google Sheets و Excel و Numbers
    # ملاحظة OOXML: showDropDown=False هو ما يُظهر سهم القائمة المنسدلة!
    if job_labels:
        job_col_letter = get_column_letter(col_index_by_key['job'])
        dv_jobs = DataValidation(
            type='list',
            formula1=f"='{LISTS_SHEET_NAME}'!$A$2:$A${len(job_labels) + 1}",
            allow_blank=True,
            showDropDown=False,
        )
        dv_jobs.errorStyle = 'warning'
        dv_jobs.promptTitle = 'الوظيفة / القسم'
        dv_jobs.prompt = 'اختر الوظيفة من القائمة المسجلة في النظام (أو اتركها فارغة لاستكمالها لاحقاً).'
        dv_jobs.errorTitle = 'وظيفة غير مسجلة'
        dv_jobs.error = 'يفضّل اختيار وظيفة من القائمة المنسدلة.'
        ws.add_data_validation(dv_jobs)
        dv_jobs.add(f'{job_col_letter}2:{job_col_letter}{max_data_row}')

    if show_rank_column and rank_labels:
        rank_col_letter = get_column_letter(col_index_by_key['rank_level'])
        dv_ranks = DataValidation(
            type='list',
            formula1=f"='{LISTS_SHEET_NAME}'!$C$2:$C${len(rank_labels) + 1}",
            allow_blank=True,
            showDropDown=False,
        )
        dv_ranks.errorStyle = 'warning'
        dv_ranks.promptTitle = 'نطاق الرؤية والتحكم'
        dv_ranks.prompt = f'الافتراضي عند تركه فارغاً: {default_rank_label}.'
        ws.add_data_validation(dv_ranks)
        dv_ranks.add(f'{rank_col_letter}2:{rank_col_letter}{max_data_row}')

    rule_col_letter = get_column_letter(col_index_by_key['rule_application_mode'])
    dv_rules = DataValidation(
        type='list',
        formula1=f"='{LISTS_SHEET_NAME}'!$B$2:$B${len(_RULE_MODE_LABELS) + 1}",
        allow_blank=True,
        showDropDown=False,
    )
    dv_rules.errorStyle = 'warning'
    dv_rules.promptTitle = 'طريقة تطبيق التأخير والخصم'
    dv_rules.prompt = 'الافتراضي عند تركه فارغاً: تطبيق القواعد تلقائياً.'
    ws.add_data_validation(dv_rules)
    dv_rules.add(f'{rule_col_letter}2:{rule_col_letter}{max_data_row}')

    # محتوى ورقة «تعليمات» (مخصص بدقة حسب الصلاحيات ومستوى الرؤية لمنع أي تسريب)
    help_title_fill = PatternFill(start_color='1E293B', end_color='1E293B', fill_type='solid')
    help_title_font = Font(name='Arial', size=12, bold=True, color='FFFFFF')
    help_label_font = Font(name='Arial', size=10, bold=True, color='1E293B')
    help_body_font = Font(name='Arial', size=10, color='334155')

    ws_help.merge_cells('A1:B1')
    ws_help['A1'] = 'تعليمات استيراد الموظفين بالجملة (Excel / CSV)'
    ws_help['A1'].fill = help_title_fill
    ws_help['A1'].font = help_title_font
    ws_help['A1'].alignment = Alignment(horizontal='right', vertical='center')
    ws_help.row_dimensions[1].height = 30

    instructions_rows = [
        ('العمود الأساسي المطلوب', '«اسم الموظف» فقط. يمكنك ترك أي عمود آخر فارغاً واستكماله بسرعة لاحقاً من شاشة «استكمال البيانات السريع».'),
        ('مواعيد الوردية (بداية ونهاية العمل)', 'بداية ونهاية الوردية تُسحب تلقائياً من إعدادات الحضور والانصراف العامة ولا يلزم إدخالها في الشيت.'),
    ]
    if show_rank_column:
        allowed_desc = ' / '.join(rank_labels)
        instructions_rows.append((
            'نطاق الرؤية والتحكم',
            f'الخيارات المتاحة: ({allowed_desc}). عند تركه فارغاً يُطبّق تلقائياً «{default_rank_label}».',
        ))
    instructions_rows.extend([
        ('طريقة تطبيق التأخير والخصم', 'عند تركها فارغة يُطبّق تلقائياً «تطبيق القواعد تلقائياً».'),
        ('تاريخ التعيين وتاريخ ترك العمل', 'اختياري بصيغة YYYY-MM-DD وبأرقام إنجليزية (مثال: 2026-01-15). عند ترك تاريخ التعيين فارغاً يُحسب الموظف شغالاً من أول الشهر.'),
    ])
    if include_salary:
        instructions_rows.append((
            'المرتب الشهري (اختياري)',
            'يمكن تركه فارغاً واستكماله لاحقاً من شاشة الاستكمال السريع أو برفع شيت محدث بنفس كود البصمة.',
        ))
    instructions_rows.extend([
        ('التحديث الذكي بكود البصمة (Upsert)', 'إذا وُجد موظف بنفس «كود البصمة»، لا يتم تكراره بل تُحدّث الخانات الممتلئة فقط في الشيت دون مسح بياناته السابقة.'),
        ('سطر المثال الإرشادي', 'السطر الثاني في ورقة «الموظفين» هو مثال توضيحي فقط ويتم تجاهله تلقائياً عند الاستيراد.'),
        ('الأرقام والتنسيق', 'استخدم الأرقام الإنجليزية (0123456789)؛ كما يقوم النظام تلقائياً بتحويل أي أرقام عربية إلى إنجليزية عند الرفع.'),
    ])

    ws_help.column_dimensions['A'].width = 34
    ws_help.column_dimensions['B'].width = 88
    for idx, (topic, desc) in enumerate(instructions_rows, start=3):
        c1 = ws_help.cell(row=idx, column=1, value=topic)
        c2 = ws_help.cell(row=idx, column=2, value=desc)
        c1.font = help_label_font
        c2.font = help_body_font
        c1.alignment = Alignment(horizontal='right', vertical='center', wrap_text=True)
        c2.alignment = Alignment(horizontal='right', vertical='center', wrap_text=True)
        c1.border = cell_border
        c2.border = cell_border
        ws_help.row_dimensions[idx].height = 26

    output = io.BytesIO()
    wb.save(output)
    return output.getvalue()


# ---------------------------------------------------------------------------
# تحليل قيم الخلايا عند الاستيراد
# ---------------------------------------------------------------------------

def _clean_cell_text(value) -> str:
    if value is None:
        return ''
    if isinstance(value, bool):
        return ''
    if isinstance(value, (int, float)):
        if isinstance(value, float):
            if not math.isfinite(value):
                return ''
            if value.is_integer():
                return str(int(value))
            return f'{value:g}'
        return str(value)
    return to_latin_digits(str(value)).strip()


def clean_biometric_code(value) -> str:
    """تنظيف كود البصمة (تحويل أرقام عربية/فارسية وإزالة .0 من أرقام إكسيل)."""
    text = _clean_cell_text(value)
    if re.fullmatch(r'\d+\.0+', text):
        text = text.split('.', 1)[0]
    return text.strip()


def parse_import_date(value):
    """تحويل تاريخ من خلية Excel أو نص إلى datetime.date أو None."""
    if value is None or value == '':
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return None
        serial = int(value)
        if 20000 <= serial <= 80000:
            return _EXCEL_EPOCH + timedelta(days=serial)
        return None

    text = to_latin_digits(str(value)).strip()
    if not text:
        return None
    # رقم تسلسلي نصي من Excel
    if re.fullmatch(r'\d{5}(\.\d+)?', text):
        serial = int(float(text))
        if 20000 <= serial <= 80000:
            return _EXCEL_EPOCH + timedelta(days=serial)

    # اقتطاع الوقت إن وُجد (مثل 2026-01-15 00:00:00)
    date_part = text.split('T')[0].split(' ')[0].strip()
    for fmt in ('%Y-%m-%d', '%Y/%m/%d', '%d/%m/%Y', '%d-%m-%Y', '%Y.%m.%d', '%d.%m.%Y'):
        try:
            return datetime.strptime(date_part, fmt).date()
        except ValueError:
            continue
    return None


def parse_import_salary(value):
    """
    تحويل المرتب الشهري من خلية الشيت.
    يرجع (float_value | None, error_message | None).
    """
    if value is None or value == '':
        return None, None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        num = float(value)
        if not math.isfinite(num):
            return None, 'قيمة المرتب غير صالحة'
        return num, None

    text = to_latin_digits(str(value)).strip()
    if not text:
        return None, None
    # إزالة رموز العملة والفواصل
    cleaned = re.sub(r'(ج\.م|جنيه|ج|egp|le|l\.e|\s|,)', '', text, flags=re.IGNORECASE)
    if not cleaned:
        return None, None
    try:
        num = float(cleaned)
    except ValueError:
        return None, f'قيمة المرتب «{text}» ليست رقماً صالحاً'
    if not math.isfinite(num):
        return None, f'قيمة المرتب «{text}» غير صالحة'
    return num, None


def parse_import_rank(value):
    """
    تحويل قيمة «نطاق الرؤية والتحكم» إلى رقم رتبة (1 / 2 / 3) أو None عند تركها فارغة.
    """
    text = _clean_cell_text(value)
    if not text:
        return None
    if text in ('1', '2', '3'):
        return int(text)
    norm = normalize_lookup_key(text)
    if any(k in norm for k in ('الاول', 'اداره عليا', 'اعلي', 'level 1', 'rank 1', 'top', 'management')):
        return RANK_LEVEL_ONE
    if any(k in norm for k in ('الثاني', 'اشراف', 'متقدم', 'level 2', 'rank 2', 'supervis')):
        return RANK_LEVEL_TWO
    if any(k in norm for k in ('الثالث', 'عام', 'level 3', 'rank 3', 'general', 'default')):
        return RANK_LEVEL_THREE
    return None


def parse_import_rule_mode(value):
    """
    تحويل قيمة «طريقة تطبيق التأخير والخصم» إلى ('auto' | 'manual_review' | None).
    """
    text = _clean_cell_text(value)
    if not text:
        return None
    norm = normalize_lookup_key(text)
    if any(k in norm for k in ('يدو', 'مراجعه', 'manual', 'review')):
        return 'manual_review'
    if any(k in norm for k in ('تلقائ', 'تلقاي', 'auto', 'automatic')):
        return 'auto'
    return None


def is_example_import_row(name_text: str) -> bool:
    """التعرف التلقائي على صف المثال الإرشادي لتجاهله عند الاستيراد."""
    norm = normalize_lookup_key(name_text)
    if not norm:
        return False
    return (
        norm.startswith('مثال ارشادي')
        or 'يحذف او يتجاهل تلقائيا' in norm
        or 'يحذف او يتجاهل تلقايا' in norm
        or norm == normalize_lookup_key(EXAMPLE_ROW_NAME)
    )


# ---------------------------------------------------------------------------
# قراءة ملفات CSV و XLSX
# ---------------------------------------------------------------------------

def _sniff_csv_delimiter(text: str) -> str:
    sample_lines = [line for line in text.splitlines()[:20] if line.strip()][:10]
    sample = '\n'.join(sample_lines)
    if not sample:
        return ','
    try:
        return csv.Sniffer().sniff(sample, delimiters=',;\t|').delimiter
    except csv.Error:
        counts = {d: sample.count(d) for d in (',', ';', '\t', '|')}
        best = max(counts, key=counts.get)
        return best if counts[best] > 0 else ','


def _read_csv_rows(content: bytes) -> list:
    text = None
    for encoding in ('utf-8-sig', 'utf-8', 'cp1256', 'windows-1256', 'latin-1'):
        try:
            text = content.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = content.decode('utf-8', errors='replace')
    delimiter = _sniff_csv_delimiter(text)
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    return [list(row) for row in reader]


MAX_XLSX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
MAX_XLSX_IMPORT_ROWS = 10000


def _read_xlsx_rows(content: bytes) -> list:
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile:
        raise ValueError('ملف الإكسيل غير صالح أو تالف')

    with archive:
        # حماية ضد هجمات قنابل الضغط (ZIP Bomb): الحد الأقصى للحجم غير المضغوط 25 ميجابايت.
        total_uncompressed = sum(info.file_size for info in archive.infolist())
        if total_uncompressed > MAX_XLSX_UNCOMPRESSED_BYTES:
            raise ValueError('حجم محتوى ملف الإكسيل بعد فك الضغط يتجاوز الحد الآمن المسموح (25 ميجابايت)')

    try:
        wb = load_workbook(io.BytesIO(content), data_only=True, read_only=True)
    except Exception:
        raise ValueError('تعذر قراءة محتوى ملف الإكسيل')

    try:
        if EMPLOYEE_SHEET_NAME in wb.sheetnames:
            ws = wb[EMPLOYEE_SHEET_NAME]
        else:
            ws = wb.active
        if ws is None:
            raise ValueError('الملف لا يحتوي على ورقة عمل صالحة')
        rows = []
        for idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
            if idx > MAX_XLSX_IMPORT_ROWS:
                raise ValueError(f'عدد صفوف الملف يتجاوز الحد الأقصى المسموح ({MAX_XLSX_IMPORT_ROWS} صف)')
            rows.append(list(row))
        return rows
    finally:
        wb.close()


def _detect_header_mapping(raw_rows: list):
    """
    اكتشاف صف العناوين وربط كل عمود بمفتاحه المنطقي.
    يعيد (header_row_index, col_map).
    """
    for idx, row in enumerate(raw_rows[:10]):
        col_map = {}
        for col_idx, cell_val in enumerate(row):
            key = _HEADER_LOOKUP.get(normalize_lookup_key(cell_val))
            if key and key not in col_map:
                col_map[key] = col_idx
        if 'name' in col_map or 'biometric_code' in col_map:
            return idx, col_map

    # افتراضي حسب ترتيب القالب الرسمي (8 أعمدة)
    default_map = {
        'name': 0,
        'biometric_code': 1,
        'job': 2,
        'monthly_salary': 3,
        'rank_level': 4,
        'rule_application_mode': 5,
        'hire_date': 6,
        'termination_date': 7,
    }
    return -1, default_map


def parse_employee_import_sheet(filename: str, content: bytes) -> dict:
    """
    قراءة وتحليل شيت استيراد الموظفين (.xlsx أو .csv).
    يعيد:
        {
            'rows': [...],
            'skipped_rows': int,
            'errors': [{'row': int, 'field': str, 'message': str}, ...],
        }
    """
    lower_name = str(filename or '').strip().lower()
    if lower_name.endswith(('.xlsx', '.xlsm')):
        raw_rows = _read_xlsx_rows(content)
    else:
        raw_rows = _read_csv_rows(content)

    if not raw_rows:
        return {'rows': [], 'skipped_rows': 0, 'errors': []}

    header_idx, col_map = _detect_header_mapping(raw_rows)
    start_idx = header_idx + 1

    parsed_rows = []
    skipped_rows = 0
    errors = []

    def get_cell(row_vals, key):
        col_idx = col_map.get(key)
        if col_idx is None or col_idx >= len(row_vals):
            return None
        return row_vals[col_idx]

    for row_offset, raw_row in enumerate(raw_rows[start_idx:], start=start_idx + 1):
        # تجاهل الصفوف الفارغة تماماً
        if not raw_row or all(_clean_cell_text(v) == '' for v in raw_row):
            continue

        raw_name = _clean_cell_text(get_cell(raw_row, 'name'))
        raw_code = clean_biometric_code(get_cell(raw_row, 'biometric_code'))

        # تجاهل صف المثال الإرشادي تلقائياً
        if is_example_import_row(raw_name):
            skipped_rows += 1
            continue

        raw_job = _clean_cell_text(get_cell(raw_row, 'job'))
        raw_salary_cell = get_cell(raw_row, 'monthly_salary')
        raw_salary_text = _clean_cell_text(raw_salary_cell)
        raw_rank_text = _clean_cell_text(get_cell(raw_row, 'rank_level'))
        raw_rule_text = _clean_cell_text(get_cell(raw_row, 'rule_application_mode'))
        raw_hire_cell = get_cell(raw_row, 'hire_date')
        raw_hire_text = _clean_cell_text(raw_hire_cell)
        raw_term_cell = get_cell(raw_row, 'termination_date')
        raw_term_text = _clean_cell_text(raw_term_cell)
        raw_phone = _clean_cell_text(get_cell(raw_row, 'phone'))
        raw_national_id = _clean_cell_text(get_cell(raw_row, 'national_id'))
        raw_notes = _clean_cell_text(get_cell(raw_row, 'notes'))

        parsed_rows.append({
            'row_number': row_offset,
            'name': raw_name,
            'biometric_code': raw_code,
            'job_raw': raw_job,
            'salary_raw': raw_salary_cell,
            'salary_has_value': raw_salary_text != '',
            'rank_raw': raw_rank_text,
            'rank_parsed': parse_import_rank(raw_rank_text),
            'rule_mode_raw': raw_rule_text,
            'rule_mode_parsed': parse_import_rule_mode(raw_rule_text),
            'hire_date_raw': raw_hire_text,
            'hire_date_parsed': parse_import_date(raw_hire_cell) if raw_hire_text else None,
            'termination_date_raw': raw_term_text,
            'termination_date_parsed': parse_import_date(raw_term_cell) if raw_term_text else None,
            'phone': raw_phone,
            'national_id': raw_national_id,
            'notes': raw_notes,
        })

    return {
        'rows': parsed_rows,
        'skipped_rows': skipped_rows,
        'errors': errors,
    }
