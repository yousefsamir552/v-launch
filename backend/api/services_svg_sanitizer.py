"""
Strict Backend SVG Sanitizer for Custom UI Icons (Illustrator-friendly, XSS & XXE safe).

Enforces:
- Max upload size: 100 KB.
- Rejects non-SVG, malformed XML, null bytes, <!DOCTYPE / <!ENTITY (XXE / Billion Laughs).
- Strips ALL dangerous tags (<script>, <foreignObject>, <iframe>, <object>, <embed>,
  <audio>, <video>, <link>, <meta>, <base>, <form>, <style>, animation/handler tags, etc.),
  while safely inlining harmless Illustrator `.cls-1 { fill:...; stroke:... }` presentation
  rules before discarding <style> so Adobe Illustrator exports render accurately.
- Strips ALL event handler attributes (on*) and rejects/strips any href/xlink:href/src
  starting with javascript:, data:, vbscript:, http://, https://, or // (allows only internal #id).
- Ensures root <svg> has a valid viewBox (derived from width/height if absent) and removes
  fixed width/height attributes so icons scale crisply inside Tailwind containers.
- Optionally converts non-none/non-transparent fill & stroke values to currentColor so
  icons adapt automatically to Light Mode and Night Mode.
"""

import re
from xml.etree import ElementTree as StdET

from django.core.exceptions import ValidationError

try:  # pragma: no cover - optional hardened parser when installed
    from defusedxml import ElementTree as SafeET  # type: ignore
except ImportError:
    SafeET = StdET


MAX_SVG_UPLOAD_BYTES = 100 * 1024  # 100 KB
CUSTOM_ICON_KEY_RE = re.compile(r'^[a-z0-9_]{2,64}$')

SVG_NS = 'http://www.w3.org/2000/svg'
XLINK_NS = 'http://www.w3.org/1999/xlink'

# Strict allowlist of safe geometric & structural SVG tags.
ALLOWED_SVG_TAGS = {
    'svg',
    'g',
    'path',
    'circle',
    'ellipse',
    'rect',
    'line',
    'polyline',
    'polygon',
    'defs',
    'clippath',
    'mask',
    'lineargradient',
    'radialgradient',
    'stop',
    'symbol',
    'use',
    'title',
    'desc',
    'pattern',
}

# Explicitly dangerous tags (stripped with all descendants).
DANGEROUS_SVG_TAGS = {
    'script',
    'foreignobject',
    'iframe',
    'object',
    'embed',
    'audio',
    'video',
    'link',
    'meta',
    'base',
    'form',
    'input',
    'textarea',
    'button',
    'applet',
    'style',
    'animate',
    'set',
    'animatetransform',
    'animatemotion',
    'handler',
    'listener',
    'image',
    'feimage',
}

# Safe presentation & geometry attributes allowed on SVG elements.
ALLOWED_SVG_ATTRS = {
    'viewbox',
    'preserveaspectratio',
    'd',
    'points',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'width',
    'height',
    'dx',
    'dy',
    'transform',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-opacity',
    'opacity',
    'color',
    'clip-path',
    'clip-rule',
    'mask',
    'id',
    'offset',
    'stop-color',
    'stop-opacity',
    'gradientunits',
    'gradienttransform',
    'spreadmethod',
    'patternunits',
    'patterntransform',
    'fx',
    'fy',
    'vector-effect',
    'paint-order',
    'shape-rendering',
    'role',
    'aria-hidden',
    'aria-label',
    'href',
    'xlink:href',
}

# Canonical SVG attribute case preservation for attributes that are case-sensitive in SVG.
CANONICAL_TAG_NAMES = {
    'clippath': 'clipPath',
    'lineargradient': 'linearGradient',
    'radialgradient': 'radialGradient',
}

CANONICAL_ATTR_NAMES = {
    'viewbox': 'viewBox',
    'preserveaspectratio': 'preserveAspectRatio',
    'gradientunits': 'gradientUnits',
    'gradienttransform': 'gradientTransform',
    'spreadmethod': 'spreadMethod',
    'patternunits': 'patternUnits',
    'patterntransform': 'patternTransform',
}

SAFE_STYLE_PROPERTIES = {
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-opacity',
    'opacity',
    'color',
    'clip-rule',
}

_XXE_FORBIDDEN_RE = re.compile(
    r'<!\s*(?:doctype|entity)|<\?\s*xml-stylesheet',
    re.IGNORECASE,
)
_CSS_RULE_RE = re.compile(r'([^{}]+)\{([^{}]+)\}')
_CSS_CLASS_SELECTOR_RE = re.compile(r'^\.([a-zA-Z0-9_-]+)$')
_UNSAFE_VALUE_RE = re.compile(
    r'(?:javascript\s*:|vbscript\s*:|data\s*:|expression\s*\(|@import|http\s*://|https\s*://|//)',
    re.IGNORECASE,
)
_NUMERIC_DIM_RE = re.compile(r'^\s*([0-9]+(?:\.[0-9]+)?)')
_VALID_VIEWBOX_RE = re.compile(
    r'^\s*-?\d+(?:\.\d+)?[\s,]+-?\d+(?:\.\d+)?[\s,]+\d+(?:\.\d+)?[\s,]+\d+(?:\.\d+)?\s*$'
)
_NON_COLOR_VALUES = {'none', 'transparent', 'currentcolor', 'inherit'}


def _local_name(tag_or_attr: str) -> str:
    if not isinstance(tag_or_attr, str):
        return ''
    if '}' in tag_or_attr:
        return tag_or_attr.rsplit('}', 1)[-1]
    return tag_or_attr


def _parse_dimension(raw_val) -> float:
    if not raw_val:
        return 0.0
    m = _NUMERIC_DIM_RE.match(str(raw_val))
    if not m:
        return 0.0
    try:
        val = float(m.group(1))
        return val if val > 0 else 0.0
    except (TypeError, ValueError):
        return 0.0


def _format_num(val: float) -> str:
    if abs(val - round(val)) < 1e-6:
        return str(int(round(val)))
    return f'{val:.4f}'.rstrip('0').rstrip('.')


def _is_safe_fragment_url(val: str) -> bool:
    clean = str(val or '').strip()
    if not clean:
        return False
    if clean.startswith('#'):
        return bool(re.match(r'^#[a-zA-Z0-9_.:-]+$', clean))
    return False


def _is_safe_paint_value(val: str) -> bool:
    clean = str(val or '').strip()
    if not clean:
        return False
    if _UNSAFE_VALUE_RE.search(clean):
        return False
    if clean.lower().startswith('url('):
        return bool(re.match(r'^url\(\s*#[a-zA-Z0-9_.:-]+\s*\)$', clean, re.IGNORECASE))
    return True


def _apply_current_color_to_paint(val: str) -> str:
    clean = str(val or '').strip()
    low = clean.lower()
    if not clean or low in _NON_COLOR_VALUES or low.startswith('url('):
        return clean
    return 'currentColor'


def _extract_safe_css_class_styles(root) -> dict:
    """
    Extracts harmless Illustrator class styles (e.g. `.cls-1 { fill: #000; stroke: none; }`)
    so we can inline safe presentation attributes and completely drop all <style> tags.
    """
    class_map = {}
    for elem in root.iter():
        if _local_name(elem.tag).lower() != 'style':
            continue
        css_text = ''.join(elem.itertext())
        if not css_text:
            continue
        # Remove CSS comments
        css_text = re.sub(r'/\*.*?\*/', '', css_text, flags=re.DOTALL)
        for match in _CSS_RULE_RE.finditer(css_text):
            selectors_raw, body = match.group(1), match.group(2)
            decls = _parse_safe_style_declarations(body)
            if not decls:
                continue
            for sel in selectors_raw.split(','):
                m_cls = _CSS_CLASS_SELECTOR_RE.match(sel.strip())
                if not m_cls:
                    continue
                cls_name = m_cls.group(1)
                merged = class_map.setdefault(cls_name, {})
                merged.update(decls)
    return class_map


def _parse_safe_style_declarations(style_str: str) -> dict:
    result = {}
    if not style_str:
        return result
    for part in str(style_str).split(';'):
        if ':' not in part:
            continue
        prop, val = part.split(':', 1)
        prop_low = prop.strip().lower()
        val_clean = val.strip()
        if prop_low not in SAFE_STYLE_PROPERTIES or not val_clean:
            continue
        if _UNSAFE_VALUE_RE.search(val_clean):
            continue
        if prop_low in ('fill', 'stroke', 'color', 'stop-color') and not _is_safe_paint_value(val_clean):
            continue
        result[prop_low] = val_clean
    return result


def validate_icon_key(icon_key: str) -> str:
    clean = str(icon_key or '').strip().lower()
    if not CUSTOM_ICON_KEY_RE.match(clean):
        raise ValidationError('مفتاح الأيقونة غير صالح (يُسمح بالحروف الإنجليزية الصغيرة والأرقام والشرطة السفلية فقط).')
    return clean


def sanitize_svg_content(raw_input, *, use_current_color: bool = True) -> str:
    """
    Validates and sanitizes an uploaded SVG (bytes or str).
    Returns clean, standalone, XSS/XXE-safe `<svg ...>...</svg>` markup.
    Raises `django.core.exceptions.ValidationError` on invalid/oversized/malicious XML.
    """
    if isinstance(raw_input, (bytes, bytearray)):
        raw_bytes = bytes(raw_input)
    elif isinstance(raw_input, str):
        raw_bytes = raw_input.encode('utf-8')
    else:
        raise ValidationError('لم يتم إرسال ملف SVG صالح.')

    if not raw_bytes or not raw_bytes.strip():
        raise ValidationError('ملف الأيقونة (SVG) فارغ.')

    if len(raw_bytes) > MAX_SVG_UPLOAD_BYTES:
        raise ValidationError('حجم ملف الأيقونة (SVG) يتجاوز الحد الأقصى المسموح (100 كيلوبايت).')

    if b'\x00' in raw_bytes:
        raise ValidationError('ملف SVG يحتوي على بايتات غير صالحة.')

    try:
        text = raw_bytes.decode('utf-8-sig')
    except UnicodeDecodeError as exc:
        raise ValidationError('تعذر قراءة ملف SVG؛ تأكد من أنه ملف نصي بترميز UTF-8.') from exc

    if _XXE_FORBIDDEN_RE.search(text):
        raise ValidationError('ملف SVG مرفوض أمنياً لاحتوائه على DOCTYPE أو ENTITY غير مسموح بها.')

    try:
        root = SafeET.fromstring(text.strip())
    except Exception as exc:
        raise ValidationError('ملف SVG غير صالح أو تالف (XML غير سليم).') from exc

    if _local_name(root.tag).lower() != 'svg':
        raise ValidationError('الملف المرفوع ليس ملف SVG صحيحاً (العنصر الجذري يجب أن يكون <svg>).')

    class_styles = _extract_safe_css_class_styles(root)

    def _sanitize_element(elem, is_root: bool = False):
        local_tag = _local_name(elem.tag).lower()
        if local_tag in DANGEROUS_SVG_TAGS or local_tag not in ALLOWED_SVG_TAGS:
            return None

        clean_tag = 'svg' if is_root else CANONICAL_TAG_NAMES.get(local_tag, local_tag)
        new_elem = StdET.Element(clean_tag)

        # Collect inherited class + inline style attributes first (for Illustrator exports).
        inlined_attrs = {}
        class_raw = elem.attrib.get('class', '')
        if class_raw:
            for cls_name in str(class_raw).split():
                if cls_name in class_styles:
                    inlined_attrs.update(class_styles[cls_name])

        raw_style = elem.attrib.get('style', '')
        if raw_style:
            inlined_attrs.update(_parse_safe_style_declarations(raw_style))

        # Collect explicit element attributes (explicit overrides class/style).
        raw_attrs = dict(inlined_attrs)
        orig_width = None
        orig_height = None
        for k, v in elem.attrib.items():
            if not isinstance(k, str):
                continue
            val = str(v or '').strip()
            # Handle xlink:href specifically before stripping namespace
            if k == f'{{{XLINK_NS}}}href' or k.lower() == 'xlink:href':
                raw_attrs['href'] = val
                continue
            attr_local = _local_name(k).lower()
            if attr_local in ('class', 'style', 'xmlns'):
                continue
            if attr_local == 'width' and is_root:
                orig_width = val
                continue
            if attr_local == 'height' and is_root:
                orig_height = val
                continue
            raw_attrs[attr_local] = val

        for attr_key, attr_val in raw_attrs.items():
            low_key = attr_key.lower()
            # Strip ALL event handlers (on*)
            if low_key.startswith('on'):
                continue
            # Strip dangerous URL attributes
            if low_key in ('src', 'action', 'formaction'):
                continue
            if low_key in ('href', 'xlink:href'):
                if _is_safe_fragment_url(attr_val):
                    new_elem.set('href', attr_val)
                continue
            if low_key not in ALLOWED_SVG_ATTRS:
                continue
            if _UNSAFE_VALUE_RE.search(attr_val):
                continue
            if low_key in ('clip-path', 'mask'):
                if not re.match(r'^url\(\s*#[a-zA-Z0-9_.:-]+\s*\)$', attr_val, re.IGNORECASE):
                    continue
            if low_key in ('fill', 'stroke', 'stop-color', 'color'):
                if not _is_safe_paint_value(attr_val):
                    continue
                if use_current_color and low_key in ('fill', 'stroke'):
                    attr_val = _apply_current_color_to_paint(attr_val)

            out_key = CANONICAL_ATTR_NAMES.get(low_key, low_key)
            new_elem.set(out_key, attr_val)

        if is_root:
            new_elem.set('xmlns', SVG_NS)
            existing_vb = new_elem.get('viewBox', '').strip()
            if not existing_vb or not _VALID_VIEWBOX_RE.match(existing_vb):
                w = _parse_dimension(orig_width) or 24.0
                h = _parse_dimension(orig_height) or 24.0
                new_elem.set('viewBox', f'0 0 {_format_num(w)} {_format_num(h)}')
            # Always remove fixed width/height on root <svg> so it scales crisply in containers.
            new_elem.attrib.pop('width', None)
            new_elem.attrib.pop('height', None)
            if use_current_color and 'fill' not in new_elem.attrib:
                new_elem.set('fill', 'currentColor')

        # Preserve harmless title/desc text only
        if local_tag in ('title', 'desc') and elem.text:
            new_elem.text = elem.text.strip()[:200]

        for child in elem:
            sanitized_child = _sanitize_element(child, is_root=False)
            if sanitized_child is not None:
                new_elem.append(sanitized_child)

        return new_elem

    clean_root = _sanitize_element(root, is_root=True)
    if clean_root is None or len(clean_root) == 0:
        raise ValidationError('ملف SVG لا يحتوي على أي عناصر رسومية صالحة بعد التعقيم الأمني.')

    serialized = StdET.tostring(clean_root, encoding='unicode', method='xml').strip()
    if len(serialized.encode('utf-8')) > MAX_SVG_UPLOAD_BYTES:
        raise ValidationError('حجم ملف الأيقونة بعد المعالجة يتجاوز الحد الأقصى (100 كيلوبايت).')

    return serialized
