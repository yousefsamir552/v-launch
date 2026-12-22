# دليل التشغيل الذاتي الكامل ونقل الإنتاج — Joneer ERP (السيرفر المحلي للمصنع)

هذا الدليل العملي خطوة بخطوة مُعدّ خصيصاً لتشغيل منظومة **Joneer ERP** بالكامل داخل المصنع على جهاز السيرفر الفعلي مع دعم **العمل السحابي الآمن بـ HTTPS من خارج المصنع** + **العمل المحلي الكامل 100% أوفلاين جوه المصنع حتى عند انقطاع سلك الإنترنت نهائياً**.

---

## مواصفات البيئة المستهدفة (Hardware & Network)

| العنصر | المواصفات / القيمة المقترحة |
| :--- | :--- |
| **سيرفر المصنع** | Intel Core i5-4570 • 16 GB RAM • 224 GB SSD |
| **نظام التشغيل** | Ubuntu Server 24.04 LTS (64-bit) بدون واجهة رسومية |
| **الـ IP الداخلي الثابت للسيرفر** | `192.168.1.50` (يُثبّت من الراوتر بالـ MAC Address) |
| **الراوتر** | TP-Link Archer VR2100 |
| **جهاز الإدارة** | جهاز الماك الخاص بك (macOS + Terminal) |
| **دومين نظام المصنع (ERP)** | `https://erp.yourdomain.com` (والبديل المباشر LAN: `http://192.168.1.50:8085`) |
| **دومين سيرفر الملفات (SFTPGo)** | `https://files.yourdomain.com` (والبديل المباشر LAN: `http://192.168.1.50:8086`) |
| **لوحة تحكم Coolify** | `http://192.168.1.50:8000` |
| **لوحة AdGuard Home (Split-DNS)** | `http://192.168.1.50:8053` |

### كيف تعمل الشبكة الهجينة (داخل المصنع أوفلاين + من الخارج أونلاين)؟

```mermaid
flowchart LR
    EXT["موبايل المدير خارج المصنع (4G/5G)"] -->|"Cloudflare DNS (Dynamic IP)"| ROUTER["TP-Link Archer VR2100 (Ports 80/443)"]
    LAN["موبايلات وأجهزة المصنع (Wi-Fi / LAN)"] -->|"AdGuard Home Split-DNS (*.yourdomain.com -> 192.168.1.50)"| TRAEFIK["Coolify Traefik (HTTPS)"]
    ROUTER --> TRAEFIK
    TRAEFIK -->|"erp.yourdomain.com"| WEB["Joneer Web (Nginx + Offline Cairo Fonts)"]
    TRAEFIK -->|"files.yourdomain.com"| SFTP["SFTPGo File Server"]
    LAN -.->|"بديل مباشر طوارئ بدون DNS"| WEB8085["http://192.168.1.50:8085"]
    WEB --> BACKEND["Django + Gunicorn (4 Workers)"]
    BACKEND --> PG["PostgreSQL 17"]
    BACKUP["Backup Daemon (6x Cairo + rclone)"] --> PG
    BACKUP -->|"نسخ غير هدام + تعافي تلقائي عند انقطاع النت"| GDRIVE["Google Drive"]
```

---

## المرحلة 1: نقل ملفات الويندوز القديمة وتسطيب Ubuntu Server 24.04 وتثبيت الـ IP

### 1.1 حفظ ملفات الويندوز القديمة قبل الفورمات
1. قبل مسح الويندوز من الكيسة، انقل كل فولدرات الملفات القديمة (فولدرات **HFS**، ملفات التصميمات، المحاسبة، صور السوشيال ميديا، إلخ) إلى **هارد خارجي (USB Hard Drive)**.
2. تأكد من فتح الهارد الخارجي على جهاز الماك والتأكد أن كل الملفات سليمة ومقروءة.

### 1.2 تجهيز فلاشة وتسطيب Ubuntu Server 24.04 LTS
1. حمّل ملف **Ubuntu Server 24.04 LTS (amd64)** الرسمي واحرقه على فلاشة USB باستخدام **BalenaEtcher** على جهاز الماك.
2. وصّل الكيسة بشاشة وكيبورد وكابل **إيثرنت مباشر** من راوتر `TP-Link Archer VR2100` (ممنوع Wi-Fi للسيرفر).
3. أثناء التسطيب:
   - اختر اللغة الإنجليزية و **Ubuntu Server (default)**.
   - استخدم كامل مساحة الـ SSD (`224 GB`) مع خيار LVM (مهم: وسّع الـ Logical Volume ليأخذ كامل مساحة الـ SSD المتاحة بدلاً من 100 GB الافتراضية).
   - اختر اسم مستخدم سهل مثل `joneer` وكلمة مرور قوية.
   - **مهم جداً:** فعّل خيار **Install OpenSSH server** حتى تدير السيرفر بالكامل من جهاز الماك بدون شاشة أو كيبورد.
   - لا تختَر تثبيت Docker من شاشة الـ Snap داخل التسطيب (لأن Coolify سيثبت Docker الرسمي بالنسخة الصحيحة تلقائياً).

### 1.3 تثبيت IP داخلي ثابت (`192.168.1.50`) في راوتر TP-Link Archer VR2100
1. افتح صفحة الراوتر `http://192.168.1.1` وسجل الدخول.
2. اذهب إلى: **Advanced → Network → LAN Settings → Address Reservation**.
3. اضغط **Add** واختر جهاز الـ Ubuntu من القائمة (أو اكتب الـ MAC Address بتاعه)، وحدد له الـ IP الثابت:
   - **Reserved IP Address:** `192.168.1.50`
   - فعّل **Enable This Entry** واضغط **Save**.
4. أعد تشغيل الكيسة (`sudo reboot`) وتأكد أنك تقدر تدخل عليها من جهاز الماك عبر Terminal:

```bash
ssh joneer@192.168.1.50
```

5. بعد الدخول، حدّث النظام واضبط توقيت القاهرة ومجلد ملفات السيرفر:

```bash
sudo apt update && sudo apt upgrade -y
sudo timedatectl set-timezone Africa/Cairo
sudo mkdir -p /srv/factory_files
sudo chown -R 1000:1000 /srv/factory_files
```

> **توصية أمان كهربائي (UPS):**
> يُنصح بشدة بتوصيل الكيسة + راوتر TP-Link بجهاز **UPS (مثلاً 1000VA–1500VA)** حتى لا تتعرض قاعدة بيانات `PostgreSQL` أو هارد الـ `SSD` لأي تلف عند انقطاع الكهرباء المفاجئ في المصنع، وحتى يظل السيستم والـ Wi-Fi الداخلي شغالين لحين تشغيل المولد أو إغلاق السيرفر بأمان (`sudo poweroff`).

---

## المرحلة 2: تسطيب Coolify وربط الدومين بـ Cloudflare وفتح البورتات

### 2.1 تسطيب Coolify في سطر واحد
من داخل جلسة `ssh joneer@192.168.1.50`:

```bash
curl -fsSL https://cdn.coollabs.io/coolify/install.sh | sudo bash
```

بعد انتهاء التسطيب (3–5 دقائق)، افتح لوحة Coolify من المتصفح على جهاز الماك:
- `http://192.168.1.50:8000`
- أنشئ حساب المدير الرئيسي لـ Coolify واحفظ بياناته في مكان آمن.

### 2.2 شراء الدومين وربطه بـ Cloudflare (إعداد DNS Only)
1. اشترِ دومين خاص بالمصنع (مثلاً `joneer-factory.com` من Cloudflare Registrar أو Namecheap ثم اربط الـ Nameservers بـ Cloudflare).
2. داخل لوحة **Cloudflare → DNS → Records** أضف سجلّين من نوع **A**:
   - `erp` → الـ Public IP الحالي للمصنع (اعرفه من `curl -4 ifconfig.me`) — **Proxy Status: DNS Only (سحابة رمادية)**.
   - `files` → نفس الـ Public IP — **Proxy Status: DNS Only (سحابة رمادية)**.
   - *لماذا DNS Only؟* حتى يُصدر Coolify شهادة **Let's Encrypt HTTPS** تلقائياً بدون تعارض، وحتى لا يفرض Cloudflare حد 100MB على تحميلات الباك أب أو ملفات `SFTPGo`.

### 2.3 فتح بورتات `80` و `443` في راوتر TP-Link Archer VR2100
1. افتح صفحة الراوتر `http://192.168.1.1`.
2. اذهب إلى: **Advanced → NAT Forwarding → Virtual Servers**.
3. أضف قاعدتين (Rules):
   - **القاعدة 1 (HTTP):** External Port `80` → Internal IP `192.168.1.50` → Internal Port `80` → Protocol `TCP`.
   - **القاعدة 2 (HTTPS):** External Port `443` → Internal IP `192.168.1.50` → Internal Port `443` → Protocol `TCP`.
4. اضغط **Save**. (تأكد أن خط الإنترنت لديك Public IPv4 وليس خلف CGNAT — لو الخط خلف CGNAT يمكنك طلب Public IP أو Static IP من شركة الإنترنت WE).

### 2.4 تفعيل التحديث التلقائي للـ IP الديناميكي (`Cloudflare DDNS`)
للتخلص نهائياً من مشكلة تجديد **No-IP** كل 30 يوم، سنشغّل حاوية `cloudflare-ddns` في المرحلة 6 (أو الآن) لتحديث سجلّي `erp.<domain>` و`files.<domain>` كل 5 دقائق تلقائياً فور تغيّر الـ IP من شركة الإنترنت:
1. من Cloudflare Dashboard → **My Profile → API Tokens → Create Token → Edit zone DNS**.
2. اختر الدومين بتاعك فقط وانسخ الـ Token واحفظه لملف `.env.companion`.

---

## المرحلة 3: نشر مشروع Joneer ERP على Coolify

### 3.1 إضافة المشروع كـ Docker Compose Resource
1. افتح Coolify (`http://192.168.1.50:8000`) → **Projects → Add New Resource**.
2. اختر **Public/Private Git Repository** واربط مستودع GitHub (`yousefsamir552/v-launch`).
3. اختر **Build Pack: Docker Compose** وحدد مسار الملف: `docker-compose.yml`.

### 3.2 ضبط متغيرات البيئة (Environment Variables) في Coolify
افتح تبويب **Environment Variables** في المشروع داخل Coolify وأضف المتغيرات التالية (مع استبدال القيم الحقيقية):

```env
ENVIRONMENT=production
DEBUG=False
# أنشئ مفتاحاً عشوائياً قوياً من الماك بالأمر: openssl rand -hex 32
SECRET_KEY=REPLACE_WITH_64_CHAR_RANDOM_HEX
ALLOWED_HOSTS=erp.yourdomain.com,192.168.1.50,localhost,127.0.0.1
CORS_ALLOWED_ORIGINS=https://erp.yourdomain.com,http://192.168.1.50:8085

# قاعدة البيانات المحلية (PostgreSQL 17)
POSTGRES_DB=joneer_erp
POSTGRES_USER=joneer
POSTGRES_PASSWORD=REPLACE_WITH_STRONG_DB_PASSWORD

# التخزين المحلي الدائم + حماية عدم المسح (_trash/)
STORAGE_BACKEND=local
SERVE_MEDIA_VIA_DJANGO=False

# إعدادات الأداء والبروكسي (Coolify Traefik + Nginx = 2)
DRF_NUM_PROXIES=2
WEB_CONCURRENCY=4
GUNICORN_TIMEOUT=300
JONEER_LAN_HTTP_PORT=8085
COOKIE_SECURE=True

# إعدادات النسخ الاحتياطي (سنفعل RCLONE_REMOTE في المرحلة 5)
RCLONE_REMOTE=
BACKUP_CATCHUP_INTERVAL_SECONDS=600

# (اختياري) حساب الطوارئ sudo وسر الـ Cron
SUDO_INITIAL_PASSWORD=REPLACE_WITH_SUDO_PASSWORD
CRON_SECRET=REPLACE_WITH_CRON_SECRET
```

### 3.3 ربط الدومين بـ خدمة `web` وتشغيل النشر
1. في إعدادات خدمة **`web`** داخل Coolify، اضبط الـ Domain:
   - `https://erp.yourdomain.com:80`
2. اضغط **Deploy** وانتظر حتى تبني الحاويات الأربع (`db`، `backend`، `web`، `backup`) وتظهر كلها بحالة **Healthy**.
3. اختبر الوصول الآن من متصفح جهاز الماك:
   - الرابط الرئيسي الآمن: `https://erp.yourdomain.com`
   - رابط الطوارئ المباشر على الشبكة الداخلية: `http://192.168.1.50:8085`

---

## المرحلة 4: سحب البيانات من Neon والصور من Cloudflare R2 في أمر واحد

> **قاعدة الأمان الذهبية:** لا تمسح حساب **Neon** ولا **Cloudflare R2** ولا **Render/Vercel**! سنقوم بعملية **قراءة وسحب فقط (Read-Only Pull)**، وتبقى النسخة السحابية مجمدة كـ Backup إضافي لأول شهر تشغيل.

### 4.1 تحديد اسم حاوية `backend` على السيرفر
ادخل على السيرفر عبر SSH من جهاز الماك:

```bash
ssh joneer@192.168.1.50
docker ps --format "table {{.Names}}\t{{.Status}}"
```

ابحث عن اسم حاوية الـ `backend` (مثلاً `backend-xxxx` في Coolify، أو `v-launch-backend-1` إذا شغّلت بـ `docker compose` مباشرة).

### 4.2 تنفيذ السحب الكامل (الداتابيز + كل صور R2 + توليد المصغّرات + تحديث 16 موقعاً في الداتابيز)
استبدل القيم التالية ببيانات **Neon** و **Cloudflare R2** الحقيقية ونفّذ الأمر الواحد ده:

```bash
BACKEND_CONTAINER="$(docker ps --filter 'name=backend' --format '{{.Names}}' | head -n 1)"

docker exec -it \
  -e NEON_DATABASE_URL="postgresql://USER:PASSWORD@EP-HOST.neon.tech/neondb?sslmode=require" \
  -e R2_ACCOUNT_ID="YOUR_R2_ACCOUNT_ID" \
  -e R2_ACCESS_KEY_ID="YOUR_R2_ACCESS_KEY_ID" \
  -e R2_SECRET_ACCESS_KEY="YOUR_R2_SECRET_ACCESS_KEY" \
  -e R2_BUCKET_NAME="YOUR_R2_BUCKET_NAME" \
  -e R2_PUBLIC_BASE_URL="https://pub-XXXX.r2.dev" \
  -e MIGRATION_WORKERS="6" \
  "${BACKEND_CONTAINER}" \
  /app/scripts/pull_cloud_to_factory.sh
```

### 4.3 التحقق من سلامة النقل بنسبة 100%
بعد انتهاء السكربت، راجع تقرير التحقق المولّد تلقائياً:

```bash
docker exec "${BACKEND_CONTAINER}" cat /data/backups/cloud_migration_report.json
```

تأكد من الآتي:
- `missing_files_count` يساوي **`0`**.
- أعداد الموديلات والأقمشة والإكسسوارات والفواتير مطابقة للإنتاج.
- أعد تشغيل حاوية `backend` (أو اضغط Restart في Coolify) لضمان تفريغ الكاش.
- سجل الدخول بحساب **`sudo`** من `https://erp.yourdomain.com` وافتح:
  - **الموديلات** وتأكد أن كل الصور والمصغّرات تُحمّل بسرعة فائقة من `/media/...`.
  - **الإعدادات ← النسخ الاحتياطي والاسترجاع** وتأكد أن بطاقة **خزنة الصور والملفات** تعرض `تخزين محلي` وعدد الملفات الصحيح.

---

## المرحلة 5: ربط Google Drive بـ `rclone` (نسخ تلقائي 6 مرات يومياً + عدم مسح نهائي)

المواعيد التلقائية المجدولة بتوقيت **القاهرة (`Africa/Cairo` — يدعم التوقيت الصيفي والشتوي تلقائياً)**:
`10:00` • `12:00` • `14:00` • `16:00` • `18:00` • `00:00`

- في كل موعد يُنشئ السيرفر نسخة PostgreSQL محلية داخل `/data/backups/db/` (لا تُمسح أي نسخة قديمة أبداً).
- ثم يرفع الملفات الجديدة/المعدلة فقط إلى Google Drive بأمر **`rclone copy --backup-dir`** (ممنوع الحذف نهائياً من Google Drive، وأي ملف يتغير تُحفظ نسخته القديمة داخل `archive/<timestamp>/`).
- **إذا كان الإنترنت مقطوعاً وقت الموعد:** تُحفظ النسخة محلياً بنجاح، وتُعلَّم الحالة كـ `بانتظار عودة الإنترنت` في لوحة `sudo`، ويعيد السيرفر المحاولة تلقائياً كل **10 دقائق** فور عودة الإنترنت!

### 5.1 استخراج توكن Google Drive من جهاز الماك (لأن السيرفر بدون متصفح)
على **جهاز الماك الخاص بك** (وليس السيرفر)، نفّذ:

```bash
brew install rclone
rclone authorize "drive"
```

سيفتح متصفحك على الماك لتسجيل الدخول بحساب Google Drive الخاص بالمصنع والموافقة، ثم سيطبع في الـ Terminal سطراً بين:
`Paste the following into your remote machine --->`
`{"access_token":"...","token_type":"Bearer","refresh_token":"...","expiry":"..."}`
انسخ هذا الـ JSON بالكامل.

### 5.2 حفظ ملف `rclone.conf` داخل حاوية `backup`
ادخل على السيرفر عبر SSH ونفّذ:

```bash
BACKUP_CONTAINER="$(docker ps --filter 'name=backup' --format '{{.Names}}' | head -n 1)"

docker exec -i "${BACKUP_CONTAINER}" sh -c 'cat > /config/rclone/rclone.conf' <<'EOF'
[gdrive]
type = drive
scope = drive
token = {"access_token":"PASTE_YOUR_FULL_JSON_TOKEN_HERE"}
EOF

# اختبر الاتصال بـ Google Drive وإنشاء مجلد النسخ
docker exec "${BACKUP_CONTAINER}" rclone mkdir gdrive:Joneer_ERP_Backups
docker exec "${BACKUP_CONTAINER}" rclone lsd gdrive:
```

### 5.3 تفعيل المزامنة في Coolify واختبار الباك أب الفوري
1. في **Environment Variables** داخل Coolify، حدّث المتغير:
   ```env
   RCLONE_REMOTE=gdrive:Joneer_ERP_Backups
   ```
   ثم أعد نشر / تشغيل خدمة `backup`.
2. اختبر دورة نسخ كاملة الآن يدوياً (نسخة DB محلية + رفع تزايدي إلى Google Drive):

```bash
docker exec "${BACKUP_CONTAINER}" /app/deploy/backup/run_backup_once.sh --slot manual
```

3. تحقق من ملف الحالة الذي تقرأه لوحة `sudo`:

```bash
docker exec "${BACKUP_CONTAINER}" cat /data/backups/last_gdrive_sync.json
```

4. افتح **الإعدادات ← النسخ الاحتياطي والاسترجاع** بحساب `sudo` واضغط:
   - **⬇ تحميل الداتابيز الآن على الماك (`.dump`)**
   - **📦 تحميل نسخة شاملة على الماك (`.tar.gz`)**
   وتأكد أن الملف يبدأ التحميل المباشر فوراً في `~/Downloads` بدون أي بطء أو زيادة في الرام.

---

## المرحلة 6: تشغيل السيرفر المرافق (`SFTPGo` + `AdGuard Home` + `Cloudflare DDNS`)

### 6.1 تجهيز ملف البيئة للخدمات المرافقة
على السيرفر عبر SSH:

```bash
git clone https://github.com/yousefsamir552/v-launch.git ~/joneer-companion-repo
cd ~/joneer-companion-repo
cp deploy/companion/.env.companion.example deploy/companion/.env.companion
nano deploy/companion/.env.companion
```

عدّل القيم المهمة داخل `.env.companion`:
- `SFTPGO_ADMIN_PASSWORD`: كلمة مرور قوية لمدير ملفات المصنع.
- `SFTPGO_FILES_HOST_DIR=/srv/factory_files`
- `CLOUDFLARE_API_TOKEN`: التوكن الذي أنشأته في المرحلة 2.4.
- `DDNS_DOMAINS=erp.yourdomain.com,files.yourdomain.com`

### 6.2 تحرير بورت `53` على Ubuntu Server 24.04 قبل تشغيل AdGuard Home (خطوة حاسمة!)
يستخدم Ubuntu خدمة `systemd-resolved` على البورت `53` افتراضياً؛ لتحرير البورت لـ **AdGuard Home** نفّذ:

```bash
sudo mkdir -p /etc/systemd/resolved.conf.d
cat <<'EOF' | sudo tee /etc/systemd/resolved.conf.d/adguardhome.conf
[Resolve]
DNS=127.0.0.1
DNSStubListener=no
EOF

sudo mv /etc/resolv.conf /etc/resolv.conf.backup
sudo ln -s /run/systemd/resolve/resolv.conf /etc/resolv.conf
sudo systemctl reload-or-restart systemd-resolved
```

### 6.3 تشغيل السيرفر المرافق (`SFTPGo` + `AdGuard Home` + `Cloudflare DDNS`)

```bash
cd ~/joneer-companion-repo
docker compose \
  -f deploy/companion/docker-compose.companion.yml \
  --env-file deploy/companion/.env.companion \
  --profile ddns \
  up -d
```

### 6.4 ضبط `SFTPGo` وتقسيم فولدرات المصنع (بديلاً احترافياً عن HFS)
1. افتح لوحة إدارة SFTPGo على: `http://192.168.1.50:8086/web/admin` (وللموظفين: `/web/client`).
   - *(اختياري في Coolify)*: أضف Reverse Proxy للدومين `https://files.yourdomain.com` موجهاً إلى `http://192.168.1.50:8086` ليصبح للموظفين رابط HTTPS آمن من جوه وبره المصنع.
2. أنشئ مجلدات الأقسام داخل `/srv/factory_files/` (وانسخ إليها ملفاتك القديمة من الهارد الخارجي):
   ```bash
   sudo mkdir -p /srv/factory_files/{accountant,designer,operations,social_media,shared_public}
   sudo chown -R 1000:1000 /srv/factory_files
   ```
3. داخل لوحة إدارة **SFTPGo**:
   - من **Folders**: أضف كل مجلد كـ Virtual Folder (`/srv/sftpgo/accountant`، `/srv/sftpgo/designer`، `/srv/sftpgo/operations`، `/srv/sftpgo/social_media`).
   - من **Groups**: أنشئ مجموعات (`accountant`، `designer`، `تشغيل`، `صور سوشيل ميديا`) وامنح كل مجموعة الصلاحية الدقيقة على فولدراتها فقط (`list/download/upload`، ومنع `delete` لغير المديرين!).
   - من **Users**: أنشئ حساباً لكل موظف واربطه بمجموعته.

---

## المرحلة 7: إعداد `AdGuard Home` (Split-DNS) واختبار فصل سلك الإنترنت الفعلي

هذه المرحلة هي السر وراء عمل **`https://erp.yourdomain.com`** و **`https://files.yourdomain.com`** بسرعة الشبكة المحلية (1 Gbps) وبشهادة HTTPS سليمة **حتى لو سلك الإنترنت مقطوع من الشارع تماماً!**

### 7.1 المعالج الأولي لـ AdGuard Home
1. افتح المتصفح على: `http://192.168.1.50:3000`
2. في خطوة المنافذ:
   - **Admin Web Interface:** اترك البورت **`80`** داخل الحاوية (لأن Docker يربطه بالبورت الخارجي `8053` فلا يتعارض مع Coolify!).
   - **DNS Server:** البورت **`53`**.
3. أنشئ اسم مستخدم وكلمة مرور للوحة AdGuard Home وأكمل المعالج، ثم افتح اللوحة الدائمة على:
   `http://192.168.1.50:8053`

### 7.2 إضافة قاعدة Split-DNS (DNS Rewrites)
1. من لوحة **AdGuard Home** اذهب إلى: **Filters → DNS rewrites → Add DNS rewrite**.
2. أضف القاعدة التالية:
   - **Domain name:** `*.yourdomain.com`
   - **IP address:** `192.168.1.50`
3. اضغط **Save**.
4. من **Settings → DNS settings → Upstream DNS servers** تأكد من وجود:
   - `1.1.1.1`
   - `8.8.8.8`

### 7.3 ضبط DNS المصنع في راوتر TP-Link Archer VR2100
1. افتح صفحة الراوتر `http://192.168.1.1`.
2. اذهب إلى: **Advanced → Network → LAN Settings → DHCP Server**.
3. اضبط:
   - **Primary DNS:** `192.168.1.50`
   - **Secondary DNS:** `1.1.1.1` (احتياطي فقط في حال أُغلق السيرفر للصيانة حتى لا ينقطع الإنترنت العام عن الموبايلات).
4. اضغط **Save**.

### 7.4 إغلاق `Private DNS` على موبايلات المشرفين
بعض موبايلات أندرويد وآيفون تتجاوز DNS الراوتر (وتستخدم DNS جوجل/آبل المباشر عبر الإنترنت)، لذا على موبايلات مشرفي المصنع:
- **Android:** الإعدادات ← الشبكة والإنترنت ← **DNS خاص (Private DNS)** ← اختر **إيقاف (Off)**.
- **iPhone / iPad:** الإعدادات ← Wi-Fi ← اضغط `(i)` بجانب شبكة المصنع ← **تفعيل/إلغاء Limit IP Address Tracking (iCloud Private Relay)** ← أوقفه على شبكة المصنع.

### 7.5 الاختبار الحقيقي (فصل سلك الإنترنت من الراوتر!)
قم بإجراء اختبار الحقيقة قبل إعلان الجاهزية:
1. **افصل سلك التليفون / كابل الإنترنت (WAN/DSL) فعلياً من راوتر TP-Link.**
2. افصل الـ Wi-Fi وشغّله على موبايلك داخل المصنع، ثم افتح:
   - `https://erp.yourdomain.com`
   - `https://files.yourdomain.com`
3. تحقق من قائمة التأكيد التالية بالكامل والإنترنت مفصول:
   - [ ] النظام يفتح فورياً بنفس الدومين `https://erp.yourdomain.com` بدون أي خطأ DNS.
   - [ ] كل صور الموديلات والأقمشة والإكسسوارات تظهر كاملة وفورياً.
   - [ ] **الطباعة (Print / Invoice / Model Sheet)** تعمل بخط **Cairo العربي المحلي** بشكل سليم بدون أي طلب خارجي لـ Google Fonts.
   - [ ] سيرفر الملفات `https://files.yourdomain.com` (SFTPGo) يفتح ويسمح برفع وتنزيل الملفات.
   - [ ] تشغيل نسخة احتياطية يدوية (`run_backup_once.sh --slot offline_test`) ينجح في حفظ ملف `.dump` محلياً وتظهر رسالة **«بانتظار عودة الإنترنت لإعادة المزامنة تلقائياً»** في لوحة `sudo`.
4. **أعد توصيل سلك الإنترنت في الراوتر**، وانتظر حتى 10 دقائق (أو شغّل `--sync-only`)، وتأكد أن بطاقة **مزامنة Google Drive** في لوحة `sudo` تتحول تلقائياً إلى الحالة الخضراء!

---

## أوامر الصيانة والطوارئ السريعة (Cheat Sheet)

### 1. فحص حالة كل الحاويات ومساحة الـ SSD
```bash
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
df -h /
```

### 2. أخذ نسخة احتياطية فورية ومزامنتها مع Google Drive
```bash
BACKUP_CONTAINER="$(docker ps --filter 'name=backup' --format '{{.Names}}' | head -n 1)"
docker exec "${BACKUP_CONTAINER}" /app/deploy/backup/run_backup_once.sh --slot manual
```

### 3. استرجاع نقطة زمنية (Point-in-Time Restore) بأمان تام
> الأمر ينشئ نسخة أمان `pre_restore_safety` تلقائياً قبل أي تعديل، ولا يحذف أي ملف صور (ينقل المختلف إلى `_trash/`).

```bash
BACKEND_CONTAINER="$(docker ps --filter 'name=backend' --format '{{.Names}}' | head -n 1)"

# أولاً: فحص سلامة النسخة وبصمة SHA-256 بدون أي تعديل
docker exec -it "${BACKEND_CONTAINER}" \
  python manage.py restore_factory_backup --db-file "/data/backups/db/FILE_NAME.dump" --dry-run

# ثانياً: التنفيذ الفعلي لاسترجاع قاعدة البيانات فقط
docker exec -it "${BACKEND_CONTAINER}" \
  python manage.py restore_factory_backup --db-file "/data/backups/db/FILE_NAME.dump" --yes

# أو لاسترجاع حزمة شاملة (قاعدة البيانات + الصور)
docker exec -it "${BACKEND_CONTAINER}" \
  python manage.py restore_factory_backup --bundle-file "/data/backups/bundles/FILE_NAME.tar.gz" --restore-media --yes
```

### 4. رابط الطوارئ السريع داخل المصنع
إذا واجه أي جهاز مشكلة مؤقتة في الـ DNS، يمكن فتح النظام فوراً عبر عنوان السيرفر المباشر:
- **Joneer ERP:** `http://192.168.1.50:8085`
- **SFTPGo Files:** `http://192.168.1.50:8086`
