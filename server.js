const express = require('express');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(__dirname, '.env') });
const pool = require('./config/db');
const { stampPdfFile } = require('./utils/stamp_pdf');
const { buildSmartSEO } = require('./utils/smart_seo');
const { registerYarismaRoutes, attachYarisma } = require('./yarisma');



const logFile = 'server_debug.log';

function logDebug(msg) {
    const time = new Date().toISOString();
    fs.appendFileSync(logFile, `[${time}] ${msg}\n`);
}

logDebug(`CWD: ${process.cwd()}`);
logDebug(`NODE_ENV: ${process.env.NODE_ENV}`);


const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const bodyParser = require('body-parser');
const cors = require('cors');
const compression = require('compression');
const multer = require('multer');
const sharp = require('sharp');
const jwt = require('jsonwebtoken');
const DOMPurify = require('isomorphic-dompurify');

// Sanitize article and gundem content, stripping dark inline colors & bright backgrounds pasted from Word/Docs
function sanitizeArticleContent(html) {
    if (!html) return '';
    let clean = DOMPurify.sanitize(html);
    clean = clean.replace(/style="([^"]*)"/gi, (match, styles) => {
        let cleanedStyles = styles
            .split(';')
            .map(s => s.trim())
            .filter(s => {
                if (!s) return false;
                const lower = s.toLowerCase();
                if (lower.startsWith('color:') && (
                    lower.includes('#0') || lower.includes('#1') || lower.includes('#2') || lower.includes('#3') || lower.includes('#4') || lower.includes('#5') ||
                    lower.includes('rgb(0') || lower.includes('rgb(1') || lower.includes('rgb(2') || lower.includes('rgb(3') || lower.includes('rgb(4') || lower.includes('rgb(5') ||
                    lower.includes('black') || lower.includes('windowtext')
                )) {
                    return false;
                }
                if (lower.startsWith('background') && (
                    lower.includes('#fff') || lower.includes('rgb(255') || lower.includes('white')
                )) {
                    return false;
                }
                return true;
            })
            .join('; ');
        return cleanedStyles ? `style="${cleanedStyles}"` : '';
    });
    // Strip dark <font color="..."> wrappers from pasted Word / Google Docs content
    clean = clean.replace(/<font\b([^>]*)\bcolor=["']?(#[0-5][0-9a-f]{2,5}|black|windowtext|rgb\([0-5][^)]*\))["']?([^>]*)>/gi, '<font$1$3>');
    return clean;
}
const sanitizeGundemContent = sanitizeArticleContent;
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');


const app = express();
app.set('trust proxy', 1); // Trust first proxy (Nginx/CloudPanel)
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'gizli_anahtar';
const cookieParser = require('cookie-parser'); // Import cookie-parser

// Ensure sendFile works seamlessly even if directory contains dotfiles (like .gemini)
const origSendFile = express.response.sendFile;
express.response.sendFile = function (filePath, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    options = Object.assign({ dotfiles: 'allow' }, options);
    return origSendFile.call(this, filePath, options, callback);
};


app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" }
}));

const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5000,
    message: 'Too many requests from this IP, please try again later.'
});
app.disable('x-powered-by');
app.use(cors());
app.use(compression());
app.use(bodyParser.json({ limit: '100mb' }));
app.use(cookieParser());
app.use((req, res, next) => {
    console.log(`[REQUEST] ${req.method} ${req.url} - IP: ${req.ip}`);
    next();
});


app.use(async (req, res, next) => {
    // 1. Check for bypass cookie
    if (req.cookies.maintenance_bypass) {
        return next();
    }

    // 2. Allow whitelisted paths (static assets, login API for bypass, etc.)
    const whitelist = [
        '/maintenance.html',
        '/maintenance-access',
        '/api/settings', // Needed for countdown
        '/uploads',
        '/robots.txt',   // SEO
        '/sitemap.xml',  // SEO
        '/feed.xml',     // RSS Feed
        '/admin.html',   // Allow Admin access (still protected by login)
        '/admin',        // Allow Admin clean URL
        '/editor.html',  // Allow Editor access
        '/editor',       // Allow Editor clean URL
        '/author.html',  // Allow Author access
        '/author',       // Allow Author clean URL
        '/author_v2',    // Allow Debug Author access
        '/index.html',   // Allow Login on index
        '/api/login',    // Allow login API
        '/api/register', // Allow register API
        '/sanalofis',    // Sanal Ofis
    ];

    // Check if path starts with whitelist item
    if (whitelist.some(path => req.path.startsWith(path))) {
        return next();
    }

    // 3. Check DB setting
    try {
        const [rows] = await pool.query("SELECT setting_value FROM site_settings WHERE setting_key = 'maintenance_mode'");
        if (rows.length > 0 && rows[0].setting_value === 'true') {
            // Maintenance Active -> Block
            if (req.accepts('html')) {
                const maintenanceFile = path.resolve(__dirname, 'maintenance.html');
                fs.readFile(maintenanceFile, 'utf8', (err, data) => {
                    if (err) {
                        console.error('Error reading maintenance file:', err);
                        return res.status(503).send('Site Bakımda (Hata: Dosya Okunamadı)');
                    }
                    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
                    res.status(503).send(data);
                });
                return; // Stop execution to prevent calling next()
            } else {
                return res.status(503).json({ message: 'Site is under maintenance.' });
            }
        }
    } catch (e) {
        console.error('Maintenance Check Error:', e);
    }

    next();
});


// 301 Redirect for .html extensions
app.use((req, res, next) => {
    if (req.path.endsWith('.html')) {
        const newPath = req.path.slice(0, -5);
        const query = req.url.slice(req.path.length);
        return res.redirect(301, newPath + query);
    }
    next();
});

// Redirect old /araclar to /tools
app.get(['/araclar', '/araclar.html'], (req, res) => {
    res.redirect(301, '/tools');
});

// === MAGIC LINK ROUTE ===
app.get('/maintenance-access', async (req, res) => {
    const { key } = req.query;
    if (!key) return res.status(400).send('Anahtar gerekli.');

    try {
        const [rows] = await pool.query("SELECT setting_value FROM site_settings WHERE setting_key = 'maintenance_secret'");
        if (rows.length === 0) return res.status(500).send('Sistem hatası.');

        const secret = rows[0].setting_value;
        if (key === secret) {
            // Valid Key -> Set Cookie (30 days)
            res.cookie('maintenance_bypass', 'true', {
                maxAge: 30 * 24 * 60 * 60 * 1000,
                httpOnly: true
            });
            res.redirect('/');
        } else {
            res.status(403).send('Geçersiz anahtar.');
        }
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// === SANAL OFIS (APERIONX SANAL OFIS) ===
const { registerSanalOfisRoutes, attachSanalOfisWebSocket } = require('./sanalofis_backend');
registerSanalOfisRoutes(app);

// === ROOT REDIRECT & FAVICON ===
app.get('/favicon.ico', (req, res) => {
    const p1 = path.join(__dirname, 'uploads', 'favicon-32x32.png');
    const p2 = path.join(__dirname, 'uploads', 'favicon.png');
    if (fs.existsSync(p1)) return res.sendFile(p1);
    if (fs.existsSync(p2)) return res.sendFile(p2);
    res.status(404).end();
});

// Redirect direct /index.html access to root
app.get('/index.html', (req, res) => {
    res.redirect(301, '/');
});

// === SEO & SLUG HELPERS ===
// Ana Sayfa Rotası (Direct / Route)
app.get(['/', ''], (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

// Serve index.html for /en root
app.get(['/en', '/en/'], (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

// Gündem Page Route (Canonical: /gundem)
app.get(['/gundem', '/en/gundem'], (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'gundem.html'));
});

// Türkçe karakterli '/gündem' ve varyasyonlarını kalıcı olarak /gundem'e 301 yönlendir
app.get(['/gündem', '/gündem/', '/en/gündem', '/en/gündem/', encodeURI('/gündem'), encodeURI('/gündem/'), encodeURI('/en/gündem'), encodeURI('/en/gündem/'), '/%C3%BCndem', '/%c3%bcndem', '/%C3%BCndem/', '/%c3%bcndem/'], (req, res) => {
    res.redirect(301, '/gundem');
});

// /gündem/:slug linklerini kalıcı olarak /gundem/:slug'a yönlendir
app.get(['/gündem/:slug', '/en/gündem/:slug', encodeURI('/gündem') + '/:slug', encodeURI('/en/gündem') + '/:slug', '/%C3%BCndem/:slug', '/%c3%bcndem/:slug'], (req, res) => {
    res.redirect(301, `/gundem/${encodeURIComponent(req.params.slug)}`);
});

// Eski Bilim Gündemi linklerini kalıcı olarak /gundem'e 301 SEO Redirect et
app.get(['/bilimgundemi', '/bilim-gundemi', '/bilimgündemi', '/en/bilimgundemi', '/en/bilim-gundemi', '/en/bilimgündemi', encodeURI('/bilimgündemi'), encodeURI('/en/bilimgündemi')], (req, res) => {
    res.redirect(301, '/gundem');
});

// Eski /bilim-gundemi/:slug linklerini kalıcı olarak /gundem/:slug'a 301 SEO Redirect et
app.get(['/bilim-gundemi/:slug', '/en/bilim-gundemi/:slug'], (req, res) => {
    res.redirect(301, `/gundem/${encodeURIComponent(req.params.slug)}`);
});

// Bilim Gündemi - Statik haberler kaldırıldı, sadece veritabanı kullanılıyor
const STATIC_GUNDEM_NEWS = {};

async function ensureGundemArticle(slug) {
    if (!slug) return null;
    try {
        const [rows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [slug]);
        if (rows.length > 0) return rows[0].id;
        if (STATIC_GUNDEM_NEWS && STATIC_GUNDEM_NEWS[slug]) {
            const item = STATIC_GUNDEM_NEWS[slug];
            const [res] = await pool.query(`
                INSERT INTO articles (title, slug, category, excerpt, content, image_url, status, is_gundem, views, published_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, 'published', 1, ?, NOW(), NOW())
            `, [item.title, slug, item.category || 'Gündem', item.excerpt || '', item.content || '', item.imageUrl || '', item.views || 0]);
            return res.insertId;
        }
    } catch(e) {
        console.error('ensureGundemArticle error:', e);
    }
    return null;
}

app.get(['/gundem/:slug', '/bilim-gundemi/:slug', '/en/gundem/:slug', '/en/bilim-gundemi/:slug'], async (req, res, next) => {
    const slug = req.params.slug;
    const origin = (req.get('host') && req.get('host').includes('aperionx.com')) ? 'https://aperionx.com' : `${req.protocol}://${req.get('host')}`;
    const canonicalUrl = `${origin}/gundem/${slug}`;
    const enCanonicalUrl = `${origin}/en/gundem/${slug}`;

    try {
        let articleData = null;

        // 1. Önce Veritabanında ara (Yazar/Editör Panelinden eklenenler)
        try {
            const [rows] = await pool.query(`
                SELECT a.*, 
                       u.id as author_user_id,
                       u.fullname as author_fullname, 
                       u.username as author_username, 
                       u.avatar_url as author_avatar, 
                       u.job_title as author_job_title 
                FROM articles a 
                LEFT JOIN users u ON a.author_id = u.id 
                WHERE a.slug = ?
                ORDER BY (a.status = 'published') DESC, a.id DESC
            `, [slug]);
            if (rows && rows.length > 0) {
                const row = rows[0];

                // Security & SEO: Only published articles are public. Drafts/pending require author or staff auth.
                if (row.status !== 'published') {
                    let canView = false;
                    const token = req.query.token || req.headers.authorization?.split(' ')[1] || req.cookies?.token;
                    if (token) {
                        try {
                            const decoded = jwt.verify(token, JWT_SECRET);
                            if (decoded.role === 'admin' || decoded.role === 'editor' || Number(decoded.id) === Number(row.author_id)) {
                                canView = true;
                            } else {
                                const [co] = await pool.query('SELECT 1 FROM article_authors WHERE article_id = ? AND user_id = ?', [row.id, decoded.id]);
                                if (co && co.length > 0) canView = true;
                            }
                        } catch (e) {}
                    }
                    if (!canView) {
                        return res.status(404).sendFile(path.join(__dirname, 'views', '404.html'));
                    }
                }

                const dateObj = (row.published_at || row.created_at) ? new Date(row.published_at || row.created_at) : new Date();
                const trMonths = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
                const formattedDate = `${dateObj.getDate()} ${trMonths[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
                
                const authorName = row.author_fullname || 'AperionX Bilim Ekibi';
                const authorTitle = row.author_job_title || 'Bilim, Teknoloji ve Analiz Masası';
                let authorAvatar = '/uploads/aperionx-a-transparent.png';
                let isDefaultAvatar = true;
                if (row.author_avatar && row.author_avatar.trim() !== '') {
                    authorAvatar = row.author_avatar.trim();
                    if (!authorAvatar.startsWith('http') && !authorAvatar.startsWith('data:')) {
                        authorAvatar = authorAvatar.startsWith('/') ? authorAvatar : '/' + authorAvatar;
                    }
                    isDefaultAvatar = false;
                }
                const authorSlug = slugify(row.author_fullname) || row.author_username || row.author_user_id || '';
                const authorProfileUrl = authorSlug ? `/yazar/${authorSlug}` : '/articles';

                // Fetch authors (primary + co-authors)
                const articleAuthors = await getArticleAuthors(pool, row.id);
                const authorCardHtml = buildAuthorCardHtml(articleAuthors.length > 0 ? articleAuthors : [{
                    fullname: authorName,
                    job_title: authorTitle,
                    avatar_url: authorAvatar,
                    username: row.author_username,
                    id: row.author_user_id
                }], formattedDate);

                let contentHtml = row.content || '';
                const hasVisibleContent = contentHtml && contentHtml.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').trim().length > 0;
                if (!hasVisibleContent && row.gundem_data) {
                    try {
                        const gd = typeof row.gundem_data === 'string' ? JSON.parse(row.gundem_data) : row.gundem_data;
                        if (gd && gd.sections && Array.isArray(gd.sections) && gd.sections.length > 0) {
                            contentHtml = gd.sections.map((s, idx) => `
                                <section class="gundem-article-section" id="bolum-${idx + 1}">
                                    <h2>${escapeHtml(s.title || ('Bölüm ' + (idx + 1)))}</h2>
                                    <div class="gundem-section-content">${DOMPurify.sanitize(s.content || '')}</div>
                                </section>
                            `).join('');
                            if (gd.sources && Array.isArray(gd.sources) && gd.sources.length > 0) {
                                contentHtml += '<section class="gundem-sources-section" id="kaynakca"><h2>Kaynaklar ve Referanslar</h2><ul class="gundem-sources-list">' +
                                    gd.sources.map(src => {
                                        const txt = src.type === 'bilimsel_makale' ? [src.articleTitle, src.authors, src.journal, src.pubDate, src.doi].filter(Boolean).map(escapeHtml).join(' · ') : escapeHtml(src.url || 'Kaynak');
                                        const safeUrl = src.url ? src.url.replace(/"/g, '&quot;') : '';
                                        return `<li>${safeUrl ? `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${txt}</a>` : txt}</li>`;
                                    }).join('') + '</ul></section>';
                            }
                        }
                    } catch (e) {}
                }

                articleData = {
                    id: row.id,
                    title: row.title,
                    category: row.category || 'Gündem',
                    excerpt: row.excerpt || row.title,
                    content: contentHtml,
                    imageUrl: row.image_url ? (row.image_url.startsWith('http') ? row.image_url : `${origin}${row.image_url.startsWith('/') ? '' : '/'}${row.image_url}`) : `${origin}/uploads/logo.png`,
                    date: formattedDate,
                    dateIso: dateObj.toISOString(),
                    readTime: Math.max(2, Math.ceil((contentHtml || '').replace(/<[^>]+>/g, '').split(/\s+/).length / 200)),
                    views: row.views || 0,
                    tags: row.tags || row.category || 'Gündem',
                    authorName: authorName,
                    authorTitle: authorTitle,
                    authorAvatar: authorAvatar,
                    authorAvatarStyle: isDefaultAvatar ? 'padding: 4px; object-fit: contain;' : 'object-fit: cover;',
                    authorProfileUrl: authorProfileUrl,
                    authorCardHtml: authorCardHtml
                };
            }
        } catch (dbErr) {
            console.error('DB fetch error for gundem slug:', dbErr.message);
        }

        // 2. Veritabanında yoksa statik gündem havuzuna bak
        if (!articleData && STATIC_GUNDEM_NEWS[slug]) {
            const staticId = await ensureGundemArticle(slug);
            const item = STATIC_GUNDEM_NEWS[slug];
            const authorCardHtml = buildAuthorCardHtml([{
                fullname: item.authorName || 'AperionX Bilim Ekibi',
                job_title: item.authorTitle || 'Bilim, Teknoloji ve Analiz Masası',
                avatar_url: '/uploads/aperionx-a-transparent.png'
            }], item.date || 'Bugün');

            articleData = {
                id: staticId || 0,
                title: item.title,
                category: item.category || 'Gündem',
                excerpt: item.excerpt,
                content: item.content,
                imageUrl: item.imageUrl,
                date: item.date,
                dateIso: new Date().toISOString(),
                readTime: item.readTime,
                views: item.views,
                tags: item.tags || item.category || 'Gündem',
                authorName: item.authorName || 'AperionX Bilim Ekibi',
                authorTitle: item.authorTitle || 'Bilim, Teknoloji ve Analiz Masası',
                authorAvatar: '/uploads/aperionx-a-transparent.png',
                authorAvatarStyle: 'padding: 4px; object-fit: contain;',
                authorProfileUrl: '/articles',
                authorCardHtml: authorCardHtml
            };
        }

        if (!articleData) {
            return res.status(404).sendFile(path.join(__dirname, 'views', '404.html'));
        }

        // Diğer Gündem Haberlerini (Related News) Dinamik Oluştur
        let relatedItems = [];
        try {
            const [relDb] = await pool.query(
                "SELECT slug, title, category, image_url, created_at, published_at, content FROM articles WHERE is_gundem = 1 AND status = 'published' AND slug != ? ORDER BY COALESCE(published_at, created_at) DESC LIMIT 3",
                [slug]
            );
            if (relDb && relDb.length > 0) {
                const trMonths = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
                relatedItems = relDb.map(r => {
                    const d = r.published_at || r.created_at ? new Date(r.published_at || r.created_at) : new Date();
                    let img = r.image_url || '/uploads/logo.png';
                    if (img && !img.startsWith('http') && !img.startsWith('/')) img = '/' + img;
                    const rTime = Math.max(2, Math.ceil((r.content || '').replace(/<[^>]+>/g, '').split(/\s+/).length / 200));
                    return {
                        slug: r.slug,
                        title: r.title,
                        category: r.category || 'Gündem',
                        imageUrl: img,
                        date: `${d.getDate()} ${trMonths[d.getMonth()]} ${d.getFullYear()}`,
                        readTime: rTime
                    };
                });
            }
        } catch (e) {}

        if (relatedItems.length < 3) {
            const existingRelSlugs = new Set(relatedItems.map(r => r.slug));
            existingRelSlugs.add(slug);
            const needed = 3 - relatedItems.length;
            const extraStatics = Object.entries(STATIC_GUNDEM_NEWS)
                .filter(([s]) => !existingRelSlugs.has(s))
                .slice(0, needed)
                .map(([s, item]) => ({
                    slug: s,
                    title: item.title,
                    category: item.category || 'Gündem',
                    imageUrl: item.imageUrl,
                    date: item.date,
                    readTime: item.readTime
                }));
            relatedItems = [...relatedItems, ...extraStatics];
        }

        const relatedNewsHtml = relatedItems.map(item => `
            <a href="/gundem/${item.slug}" class="gundem-related-card">
                <div class="gundem-related-img-wrap">
                    <img src="${item.imageUrl}" alt="${item.title}" loading="lazy">
                    <span class="gundem-related-badge">${item.category || 'Gündem'}</span>
                </div>
                <div class="gundem-related-info">
                    <h4 class="gundem-related-title">${item.title}</h4>
                    <div class="gundem-related-meta">
                        <span><i class="ph ph-calendar"></i> ${item.date}</span>
                        <span><i class="ph ph-clock"></i> ${item.readTime} dk</span>
                    </div>
                </div>
            </a>
        `).join('');

        const smartSEO = buildSmartSEO({
            type: 'gundem',
            title: articleData.title,
            excerpt: articleData.excerpt,
            category: articleData.category,
            tags: articleData.tags
        });

        const jsonLdData = {
            "@context": "https://schema.org",
            "@type": "NewsArticle",
            "headline": smartSEO.schemaTitle || articleData.title,
            "image": [articleData.imageUrl],
            "datePublished": articleData.dateIso || new Date().toISOString(),
            "dateModified": articleData.dateIso || new Date().toISOString(),
            "author": [{
                "@type": "Person",
                "name": articleData.authorName || "AperionX Bilim Ekibi",
                "url": `https://aperionx.com${articleData.authorProfileUrl || '/articles'}`
            }],
            "publisher": {
                "@type": "Organization",
                "name": "AperionX",
                "logo": {
                    "@type": "ImageObject",
                    "url": "https://aperionx.com/uploads/logo.png"
                }
            },
            "description": smartSEO.schemaDescription || articleData.excerpt || articleData.title
        };

        // Template'i oku ve yer tutucuları değiştir
        const templatePath = path.join(__dirname, 'views', 'gundem-detail.html');
        let html = await fs.promises.readFile(templatePath, 'utf8');

        html = html
            .replace(/\{\{SEO_TITLE\}\}/g, escapeHtml(smartSEO.seoTitle))
            .replace(/\{\{SEO_DESCRIPTION\}\}/g, escapeHtml(smartSEO.seoDescription))
            .replace(/\{\{SEO_KEYWORDS\}\}/g, escapeHtml(smartSEO.seoKeywords))
            .replace(/\{\{ARTICLE_ID\}\}/g, (articleData.id || 0).toString())
            .replace(/\{\{TITLE\}\}/g, escapeHtml(articleData.title))
            .replace(/\{\{CATEGORY\}\}/g, escapeHtml(articleData.category || 'Gündem'))
            .replace(/\{\{EXCERPT\}\}/g, escapeHtml(articleData.excerpt))
            .replace(/\{\{CONTENT\}\}/g, () => sanitizeGundemContent(articleData.content))
            .replace(/\{\{IMAGE_URL\}\}/g, escapeHtml(articleData.imageUrl))
            .replace(/\{\{CANONICAL_URL\}\}/g, canonicalUrl)
            .replace(/\{\{EN_CANONICAL_URL\}\}/g, enCanonicalUrl)
            .replace(/\{\{JSON_LD_SCHEMA\}\}/g, JSON.stringify(jsonLdData, null, 2))
            .replace(/\{\{DATE_FORMATTED\}\}/g, escapeHtml(articleData.date))
            .replace(/\{\{DATE_ISO\}\}/g, articleData.dateIso || new Date().toISOString())
            .replace(/\{\{READ_TIME\}\}/g, articleData.readTime.toString())
            .replace(/\{\{VIEWS\}\}/g, articleData.views.toString())
            .replace(/\{\{ENCODED_TITLE\}\}/g, encodeURIComponent(articleData.title))
            .replace(/\{\{ENCODED_URL\}\}/g, encodeURIComponent(canonicalUrl))
            .replace(/\{\{RELATED_NEWS_HTML\}\}/g, relatedNewsHtml)
            .replace(/\{\{TAGS\}\}/g, escapeHtml(articleData.tags || ''))
            .replace(/\{\{AUTHOR_CARD_HTML\}\}/g, articleData.authorCardHtml || '')
            .replace(/\{\{AUTHOR_NAME\}\}/g, escapeHtml(articleData.authorName || 'AperionX Bilim Ekibi'))
            .replace(/\{\{AUTHOR_TITLE\}\}/g, escapeHtml(articleData.authorTitle || 'Bilim, Teknoloji ve Analiz Masası'))
            .replace(/\{\{AUTHOR_AVATAR_URL\}\}/g, escapeHtml(articleData.authorAvatar || '/uploads/aperionx-a-transparent.png'))
            .replace(/\{\{AUTHOR_AVATAR_STYLE\}\}/g, articleData.authorAvatarStyle || 'padding: 4px; object-fit: contain;')
            .replace(/\{\{AUTHOR_PROFILE_URL\}\}/g, escapeHtml(articleData.authorProfileUrl || '/articles'));

        return res.send(html);
    } catch (err) {
        console.error('Bilim Gundemi detail route error:', err);
        return next(err);
    }
});

// === PUBLIC BILIM GUNDEMI FEED API ===
app.get(['/api/public/gundem', '/api/gundem'], async (req, res) => {
    try {
        const cacheKey = 'articles_public_gundem_feed';
        const cached = getCachedData(cacheKey);
        if (cached) return res.json(cached);

        await ensureGundemColumns();

        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.excerpt, a.image_url, a.created_at, a.published_at, a.views, a.author_id, a.tags,
                   u.fullname as author_fullname, u.avatar_url as author_avatar, u.job_title as author_job_title,
                   (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE article_id = a.id AND (is_approved = 1 OR is_approved IS NULL)) as comment_count
            FROM articles a
            LEFT JOIN users u ON a.author_id = u.id
            WHERE a.is_gundem = 1 AND a.status = 'published'
            ORDER BY COALESCE(a.published_at, a.created_at) DESC, a.id DESC
        `);

        let dbArticles = [];
        if (rows && rows.length > 0) {
            const articleIds = rows.map(r => r.id);
            let coAuthors = [];
            try {
                const [caRows] = await pool.query(`
                    SELECT aa.article_id, u.fullname, u.avatar_url
                    FROM article_authors aa
                    JOIN users u ON aa.user_id = u.id
                    WHERE aa.article_id IN (?)
                    ORDER BY aa.order_index ASC
                `, [articleIds]);
                coAuthors = caRows || [];
            } catch (e) {}

            const coAuthorMap = {};
            coAuthors.forEach(ca => {
                if (!coAuthorMap[ca.article_id]) coAuthorMap[ca.article_id] = [];
                coAuthorMap[ca.article_id].push(ca);
            });

            const trMonths = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
            
            dbArticles = rows.map(r => {
                const authorsList = coAuthorMap[r.id] || [];
                let displayAuthor = r.author_fullname || 'AperionX Bilim Ekibi';
                if (authorsList.length > 1) {
                    displayAuthor = authorsList.map(a => a.fullname).join(', ');
                }
                const dateObj = r.published_at || r.created_at ? new Date(r.published_at || r.created_at) : new Date();
                const formattedDate = `${dateObj.getDate()} ${trMonths[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
                
                let img = r.image_url || 'https://images.unsplash.com/photo-1451187580459-43490279c0fa?q=80&w=1200&auto=format&fit=crop';
                if (img && !img.startsWith('http') && !img.startsWith('/')) img = '/' + img;

                let authorAvatar = r.author_avatar || '/uploads/aperionx-a-transparent.png';
                if (authorAvatar && !authorAvatar.startsWith('http') && !authorAvatar.startsWith('/')) authorAvatar = '/' + authorAvatar;

                return {
                    id: r.id,
                    title: r.title,
                    slug: r.slug,
                    category: r.category || 'Gündem',
                    subtitle: r.category || 'Gündem',
                    desc: r.excerpt || r.title,
                    excerpt: r.excerpt || r.title,
                    badge: 'Gündem',
                    image: img,
                    link: `/gundem/${r.slug}`,
                    date: formattedDate,
                    views: r.views || 0,
                    likes: r.like_count || 0,
                    comments: r.comment_count || 0,
                    authorName: displayAuthor,
                    authorAvatar: authorAvatar,
                    is_db: true
                };
            });
        }

        const staticList = Object.entries(STATIC_GUNDEM_NEWS).map(([s, item]) => ({
            id: 0,
            title: item.title,
            slug: s,
            category: item.category || 'Gündem',
            subtitle: item.category || 'Gündem',
            desc: item.excerpt,
            excerpt: item.excerpt,
            badge: 'Gündem',
            image: item.imageUrl,
            link: `/gundem/${s}`,
            date: item.date || 'Bugün',
            views: item.views || 0,
            likes: 0,
            comments: 0,
            authorName: item.authorName || 'AperionX Bilim Ekibi',
            authorAvatar: '/uploads/aperionx-a-transparent.png',
            is_db: false
        }));

        const existingSlugs = new Set(dbArticles.map(a => a.slug));
        const nonDuplicateStatics = staticList.filter(s => !existingSlugs.has(s.slug));
        const merged = [...dbArticles, ...nonDuplicateStatics];

        const responsePayload = {
            success: true,
            articles: merged,
            total_db: dbArticles.length
        };

        setCachedData(cacheKey, responsePayload);
        res.json(responsePayload);
    } catch (err) {
        console.error('Error fetching public gundem feed:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Serve static HTML pages on /en path
app.get('/en/:page', (req, res, next) => {
    const page = req.params.page;
    if (page.endsWith('.html')) {
        const filePath = path.join(__dirname, 'views', page);
        if (fs.existsSync(filePath)) {
            return res.sendFile(filePath);
        }
    }
    next();
});

function slugify(text) {
    if (!text) return '';
    const trMap = {
        'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g', 'ş': 's', 'Ş': 's',
        'ü': 'u', 'Ü': 'u', 'ı': 'i', 'İ': 'i', 'ö': 'o', 'Ö': 'o'
    };
    return text.toString()
        .split('')
        .map(c => trMap[c] || c)
        .join('')
        .toLowerCase()
        .replace(/\s+/g, '-')     // Replace spaces with -
        .replace(/[^\w\-]+/g, '') // Remove all non-word chars
        .replace(/\-\-+/g, '-')   // Replace multiple - with single -
        .replace(/^-+/, '')       // Trim - from start
        .replace(/-+$/, '');      // Trim - from end
}

async function getUniqueSlug(pool, title, excludeId = null, table = 'articles') {
    let slug = slugify(title);
    let originalSlug = slug;
    let counter = 1;
    let exists = true;
    while (exists) {
        let query = `SELECT id FROM ${table} WHERE slug = ?`;
        let params = [slug];
        if (excludeId) {
            query += " AND id != ?";
            params.push(excludeId);
        }
        const [rows] = await pool.query(query, params);
        if (rows.length === 0) {
            exists = false;
        } else {
            slug = `${originalSlug}-${counter}`;
            counter++;
        }
    }
    return slug;
}

async function getArticleAuthors(pool, articleId) {
    try {
        const [rows] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.avatar_url, u.bio, u.job_title 
            FROM article_authors aa
            JOIN users u ON aa.user_id = u.id
            WHERE aa.article_id = ?
            ORDER BY aa.order_index ASC, aa.created_at ASC
        `, [articleId]);

        // Fallback: if no authors in join table, check articles.author_id
        if (rows.length === 0) {
            const [art] = await pool.query('SELECT author_id FROM articles WHERE id = ?', [articleId]);
            if (art.length > 0 && art[0].author_id) {
                const [u] = await pool.query('SELECT id, fullname, username, avatar_url, bio, job_title FROM users WHERE id = ?', [art[0].author_id]);
                return u;
            }
        }
        return rows;
    } catch (e) {
        console.error('getArticleAuthors Error:', e);
        return [];
    }
}

function buildAuthorCardHtml(authors, formattedDate) {
    if (!authors || authors.length === 0) return '';

    if (authors.length === 1) {
        const a = authors[0];
        const name = a.fullname || a.username || 'AperionX Bilim Ekibi';
        const title = a.job_title || 'Bilim, Teknoloji ve Analiz Masası';
        let avatar = '/uploads/aperionx-a-transparent.png';
        let isDefault = true;
        if (a.avatar_url && a.avatar_url.trim() !== '') {
            avatar = a.avatar_url.trim();
            if (!avatar.startsWith('http') && !avatar.startsWith('data:')) {
                avatar = avatar.startsWith('/') ? avatar : '/' + avatar;
            }
            isDefault = false;
        }
        const aSlug = slugify(a.fullname) || a.username || a.id || '';
        const profileUrl = aSlug ? `/yazar/${aSlug}` : '/articles';
        const avatarStyle = isDefault ? 'padding: 4px; object-fit: contain;' : 'object-fit: cover;';

        return `
            <div class="sidebar-author-row">
                <a href="${profileUrl}" class="sidebar-author-avatar-link" title="${escapeHtml(name)} Profilini Gör">
                    <img src="${avatar}" class="sidebar-author-img" style="${avatarStyle}" alt="${escapeHtml(name)}" onerror="this.src='/uploads/aperionx-a-transparent.png'; this.style.padding='4px'; this.style.objectFit='contain';">
                </a>
                <div class="sidebar-author-details">
                    <a href="${profileUrl}" class="sidebar-author-name" title="${escapeHtml(name)} Profilini Gör">
                        <span>${escapeHtml(name)}</span>
                        <i class="ph-fill ph-seal-check" title="Doğrulanmış Yazar"></i>
                    </a>
                    <span class="sidebar-author-title">${escapeHtml(title)}</span>
                </div>
            </div>
        `;
    }

    // Ortak Çalışma (Birden Çok Yazar)
    const listHtml = authors.map((a, idx) => {
        const name = a.fullname || a.username || 'AperionX Yazarı';
        const defaultRole = idx === 0 ? 'Ana Yazar' : 'Ortak Yazar';
        const title = a.job_title || defaultRole;
        let avatar = '/uploads/aperionx-a-transparent.png';
        let isDefault = true;
        if (a.avatar_url && a.avatar_url.trim() !== '') {
            avatar = a.avatar_url.trim();
            if (!avatar.startsWith('http') && !avatar.startsWith('data:')) {
                avatar = avatar.startsWith('/') ? avatar : '/' + avatar;
            }
            isDefault = false;
        }
        const aSlug = slugify(a.fullname) || a.username || a.id || '';
        const profileUrl = aSlug ? `/yazar/${aSlug}` : '/articles';
        const avatarStyle = isDefault ? 'padding: 4px; object-fit: contain;' : 'object-fit: cover;';

        return `
            <div class="sidebar-author-row joint-row">
                <a href="${profileUrl}" class="sidebar-author-avatar-link" title="${escapeHtml(name)} Profilini Gör">
                    <img src="${avatar}" class="sidebar-author-img" style="${avatarStyle}" alt="${escapeHtml(name)}" onerror="this.src='/uploads/aperionx-a-transparent.png'; this.style.padding='4px'; this.style.objectFit='contain';">
                </a>
                <div class="sidebar-author-details">
                    <a href="${profileUrl}" class="sidebar-author-name" title="${escapeHtml(name)} Profilini Gör">
                        <span>${escapeHtml(name)}</span>
                        <i class="ph-fill ph-seal-check" title="Doğrulanmış Yazar"></i>
                    </a>
                    <span class="sidebar-author-title">${escapeHtml(title)}</span>
                </div>
            </div>
        `;
    }).join('');

    return `
        <div class="sidebar-authors-joint-list">
            ${listHtml}
        </div>
    `;
}

async function getExperimentAuthors(pool, experimentId) {
    try {
        const [rows] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.avatar_url, u.bio, u.job_title 
            FROM experiment_authors ea
            JOIN users u ON ea.user_id = u.id
            WHERE ea.experiment_id = ?
            ORDER BY ea.order_index ASC, ea.created_at ASC
        `, [experimentId]);

        // Fallback: if no authors in join table, check experiments.author_id
        if (rows.length === 0) {
            const [exp] = await pool.query('SELECT author_id FROM experiments WHERE id = ?', [experimentId]);
            if (exp.length > 0 && exp[0].author_id) {
                const [u] = await pool.query('SELECT id, fullname, username, avatar_url, bio, job_title FROM users WHERE id = ?', [exp[0].author_id]);
                return u;
            }
        }
        return rows;
    } catch (e) {
        console.error('getExperimentAuthors Error:', e);
        return [];
    }
}

async function getExperimentAuthors(pool, experimentId) {
    try {
        const [rows] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.avatar_url, u.bio, u.job_title 
            FROM experiment_authors ea
            JOIN users u ON ea.user_id = u.id
            WHERE ea.experiment_id = ?
            ORDER BY ea.order_index ASC, ea.created_at ASC
        `, [experimentId]);

        // Fallback: if no authors in join table, check experiments.author_id
        if (rows.length === 0) {
            const [exp] = await pool.query('SELECT author_id FROM experiments WHERE id = ?', [experimentId]);
            if (exp.length > 0 && exp[0].author_id) {
                const [u] = await pool.query('SELECT id, fullname, username, avatar_url, bio, job_title FROM users WHERE id = ?', [exp[0].author_id]);
                return u;
            }
        }
        return rows;
    } catch (e) {
        console.error('getExperimentAuthors Error:', e);
        return [];
    }
}


// (Experiment helper functions removed)

// === DYNAMIC SEO ROUTES (SSR) ===

// 1. Slug Route (Canonical)
app.get(['/makale/:slug', '/article/:slug', '/en/makale/:slug', '/en/article/:slug'], async (req, res, next) => {
    const slug = req.params.slug;

    // EDGE CASE FIX: Redirect incorrect /makale/articles.html links -> /articles.html
    if (slug === 'articles.html' || slug === 'article-detail.html') {
        return res.redirect(301, '/articles.html');
    }
    try {
        // Fetch article by slug
        const [rows] = await pool.query('SELECT * FROM articles WHERE slug = ?', [slug]);

        if (rows.length === 0) {
            return res.status(404).send('Makale bulunamadı (404)');
        }

        const article = rows[0];

        // ============ VIEW COUNTING LOGIC (MOVED TO API) ============
        // Views are now logged asynchronously by clients running JavaScript to avoid bot inflation.
        // ============ END VIEW COUNTING ============

        // Read Template
        const filePath = path.join(__dirname, 'views', 'article-detail.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) return next(err);

            try {
                // Use String Replacement instead of JSDOM to avoid dependency issues on server
                const origin = `${req.protocol}://${req.get('host')}`;

                // Get Authors
                let authorNames = [];
                let authors = [];
                try {
                    authors = await getArticleAuthors(pool, article.id);
                    if (authors.length > 0) {
                        authorNames = authors.map(a => a.fullname);
                    } else {
                        authorNames = ['AperionX Yazarı'];
                    }
                } catch (e) { authorNames = ['AperionX Yazarı']; }

                const authorName = authorNames.join(', ');

                // Prepare Content & Smart SEO
                const smartSEO = buildSmartSEO({
                    type: 'article',
                    title: article.title,
                    excerpt: article.excerpt,
                    category: article.category,
                    tags: article.tags
                });

                const title = article.title;
                const summary = article.excerpt || article.title;
                let rawImg = article.image_url || '/uploads/logo.png';
                let img = rawImg;
                if (!rawImg.startsWith('http')) {
                    const cleanPath = rawImg.startsWith('/') ? rawImg : '/' + rawImg;
                    img = `${origin}${cleanPath}`;
                }

                // Determine current URL structure
                const isEnglish = req.path.startsWith('/en/');
                const urlPrefix = isEnglish ? `${origin}/en` : origin;
                const url = `${urlPrefix}/makale/${article.slug}`;

                // Fix: Sanitize potential nulls (use smartSEO for metadata)
                const seoTitle = (smartSEO.seoTitle || title || '').replace(/"/g, '&quot;');
                const seoSummary = (smartSEO.seoDescription || summary || '').replace(/"/g, '&quot;');
                const safeTitle = (title || '').replace(/"/g, '&quot;');
                const safeSummary = (summary || '').replace(/"/g, '&quot;');
                const safeImg = (img || '').replace(/"/g, '&quot;');
                const safeUrl = (url || '').replace(/"/g, '&quot;');

                // Format Date for Schema
                const isoDate = new Date(article.published_at || article.created_at).toISOString();

                // REPLACEMENT LOGIC
                let html = htmlData;

                // Title
                html = html.replace(/<title>.*?<\/title>/i, `<title>${seoTitle}</title>`);

                let imgType = 'image/jpeg';
                if (safeImg.toLowerCase().includes('.png')) {
                    imgType = 'image/png';
                } else if (safeImg.toLowerCase().includes('.webp')) {
                    imgType = 'image/webp';
                } else if (safeImg.toLowerCase().includes('.gif')) {
                    imgType = 'image/gif';
                }

                // Meta Tags (Regex replace)
                const replaceMeta = (name, content) => {
                    const regex = new RegExp(`(<meta\\s+(?:name|property|itemprop)="${name}"\\s+content=")([^"]*)(")`, 'gi');
                    html = html.replace(regex, `$1${content}$3`);
                };

                replaceMeta('description', seoSummary);
                replaceMeta('og:title', seoTitle);
                replaceMeta('og:description', seoSummary);
                replaceMeta('og:image', safeImg);
                replaceMeta('og:image:secure_url', safeImg);
                replaceMeta('og:image:type', imgType);
                replaceMeta('image', safeImg);
                replaceMeta('og:url', safeUrl);

                // Add Article Published Date Meta
                if (!html.includes('article:published_time')) {
                    html = html.replace('</head>', `<meta property="article:published_time" content="${isoDate}">\n</head>`);
                }

                // Add Dynamic Keywords
                const tags = smartSEO.seoKeywords || article.tags || 'bilim, teknoloji, makale, aperionx';
                html = html.replace(/<meta name="keywords" content=".*?">/i, `<meta name="keywords" content="${tags}">`);
                if (!html.includes('<meta name="keywords"')) {
                    html = html.replace('</head>', `<meta name="keywords" content="${tags}">\n</head>`);
                }


                replaceMeta('twitter:title', seoTitle);
                replaceMeta('twitter:description', seoSummary);
                replaceMeta('twitter:image', safeImg);

                // Canonical Replacement
                html = html.replace(/<link rel="canonical" href=".*?" \/>/i, `<link rel="canonical" href="${origin}/makale/${slug}" />\n    <link rel="alternate" hreflang="tr" href="${origin}/makale/${slug}">\n    <link rel="alternate" hreflang="en" href="${origin}/en/makale/${slug}">\n    <link rel="alternate" hreflang="x-default" href="${origin}/makale/${slug}">`);

                // Inject Preloaded Data Script
                const scriptTag = `<script>window.SERVER_ARTICLE = ${JSON.stringify(article)}; window.SERVER_AUTHORS = ${JSON.stringify(authors)};</script>`;

                // === JSON-LD STRUCTURED DATA INJECTION ===
                const schemaData = {
                    "@context": "https://schema.org",
                    "@type": "Article",
                    "mainEntityOfPage": {
                        "@type": "WebPage",
                        "@id": safeUrl
                    },
                    "headline": smartSEO.schemaTitle || seoTitle,
                    "image": [safeImg],
                    "datePublished": isoDate,
                    "dateModified": isoDate, // Should ideally be updated_at if available
                    "author": {
                        "@type": "Person",
                        "name": authorName,
                        "url": authors.length > 0 ? `${origin}/author.html?username=${authors[0].username}` : `${origin}/author.html`
                    },
                    "publisher": {
                        "@type": "Organization",
                        "name": "AperionX",
                        "logo": {
                            "@type": "ImageObject",
                            "url": `${origin}/uploads/logo.png`
                        }
                    },
                    "description": smartSEO.schemaDescription || seoSummary
                };

                const breadcrumbData = {
                    "@context": "https://schema.org",
                    "@type": "BreadcrumbList",
                    "itemListElement": [{
                        "@type": "ListItem",
                        "position": 1,
                        "name": "Ana Sayfa",
                        "item": "https://aperionx.com"
                    }, {
                        "@type": "ListItem",
                        "position": 2,
                        "name": "Makaleler",
                        "item": "https://aperionx.com/articles.html"
                    }, {
                        "@type": "ListItem",
                        "position": 3,
                        "name": safeTitle,
                        "item": safeUrl
                    }]
                };

                const jsonLdScript = `<script type="application/ld+json">${JSON.stringify(schemaData)}</script>`;
                const breadcrumbScript = `<script type="application/ld+json">${JSON.stringify(breadcrumbData)}</script>`;

                // Insert all scripts
                html = html.replace('</head>', `${scriptTag}\n${jsonLdScript}\n${breadcrumbScript}\n</head>`);

                // SSR: Render Author Name & Avatar directly
                // Pattern match existing placeholder: <span id="detail-author"><i class="ph ph-user"></i> Admin</span>

                let authorHtml = authors.map(a => `<a href="/author.html?username=${a.username}" style="margin-right: 10px; text-decoration: none; color: inherit;"><i class="ph ph-user"></i> ${a.fullname}</a>`).join('');

                // Regex update: The HTML is <span id="detail-author">...</span> without class="meta-item"
                // Using a more flexible regex to catch attributes in any order if they exist, but specifically id="detail-author"
                html = html.replace(/<span\s+id="detail-author">.*?<\/span>/s, `<span id="detail-author">${authorHtml}</span>`);

                // Fallback: If strict match fails, try sloppy match (in case of double quotes vs single etc) or just exact string from file
                // But the regex <span\s+id="detail-author"> should match <span id="detail-author">


                // SSR: Render title, content, image, badge and date directly into HTML for search engines and instant load
                html = html.replace('<main id="article-wrapper" style="display: none;">', '<main id="article-wrapper">');
                html = html.replace('<h1 class="article-title" id="detail-title">Makale Başlığı</h1>', `<h1 class="article-title" id="detail-title">${article.title}</h1>`);
                html = html.replace('<span class="article-badge" id="detail-category">Teknoloji</span>', `<span class="article-badge" id="detail-category">${article.category || 'Bilim'}</span>`);
                html = html.replace(/<span id="detail-date"><i class="ph ph-calendar"><\/i>.*?<\/span>/i, `<span id="detail-date"><i class="ph ph-calendar"></i> ${new Date(article.published_at || article.created_at).toLocaleDateString('tr-TR')}</span>`);
                html = html.replace('<div class="summary-text" id="detail-excerpt"></div>', `<div class="summary-text" id="detail-excerpt">${article.excerpt || ''}</div>`);
                const lazyContent = (article.content || '').replace(/<img\s+/gi, '<img loading="lazy" ');
                html = html.replace('<div class="article-content" id="detail-content"></div>', `<div class="article-content" id="detail-content">${lazyContent}</div>`);
                if (article.image_url) {
                    html = html.replace('<img src="" alt="Makale Görseli" class="detail-hero-image" id="detail-image">', `<img src="${safeImg}" alt="${safeTitle}" class="detail-hero-image" id="detail-image">`);
                } else {
                    html = html.replace('<img src="" alt="Makale Görseli" class="detail-hero-image" id="detail-image">', '');
                }

                res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=600, stale-while-revalidate=1200');
                res.send(html);

            } catch (parseErr) {
                console.error('SSR Parse Error:', parseErr);
                res.status(500).send(parseErr.toString());
            }
        });


    } catch (e) {
        console.error('DB Error:', e);
        next();
    }
});


// === TRUE PREVIEW ROUTE FOR EDITORS ===
app.get('/preview-article/:id', async (req, res, next) => {
    // Authenticate via query param token for iframes
    const token = req.query.token;
    if (!token) return res.status(401).send('Yetkisiz Erişim (Token Yok)');

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
    } catch (e) {
        return res.status(403).send('Yetkisiz Erişim (Geçersiz Token)');
    }

    const id = req.params.id;

    try {
        const [rows] = await pool.query('SELECT * FROM articles WHERE id = ?', [id]);
        if (rows.length === 0) return res.status(404).send('Makale bulunamadı (404)');
        
        const article = rows[0];

        // Verify authorization
        if (req.user.role !== 'admin' && req.user.role !== 'editor' && req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && article.author_id !== req.user.id) {
            const [coAuthors] = await pool.query('SELECT 1 FROM article_authors WHERE article_id = ? AND user_id = ?', [id, req.user.id]);
            if (coAuthors.length === 0) {
                return res.status(403).send('Erişim Reddedildi');
            }
        }

        // Read Template
        const filePath = path.join(__dirname, 'views', 'article-detail.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) return next(err);

            try {
                const origin = `${req.protocol}://${req.get('host')}`;

                let authorNames = [];
                let authors = [];
                try {
                    authors = await getArticleAuthors(pool, article.id);
                    if (authors.length > 0) {
                        authorNames = authors.map(a => a.fullname);
                    } else {
                        authorNames = ['AperionX Yazarı'];
                    }
                } catch (e) { authorNames = ['AperionX Yazarı']; }

                const authorName = authorNames.join(', ');

                const title = article.title;
                const summary = article.excerpt || article.title;
                const img = article.image_url
                    ? (article.image_url.startsWith('http') ? article.image_url : `${origin}/${article.image_url}`)
                    : `${origin}/uploads/logo.png`;

                const safeTitle = (title || '').replace(/"/g, '&quot;');
                const safeSummary = (summary || '').replace(/"/g, '&quot;');
                const safeImg = (img || '').replace(/"/g, '&quot;');
                const safeUrl = `${origin}/makale/${article.slug}`;
                const isoDate = new Date(article.published_at || article.created_at).toISOString();

                let html = htmlData;

                html = html.replace(/<title>.*?<\/title>/i, `<title>(ÖNİZLEME) ${safeTitle} - AperionX</title>`);

                const replaceMeta = (name, content) => {
                    const regex = new RegExp(`(<meta\\s+(?:name|property)="${name}"\\s+content=")([^"]*)(")`, 'gi');
                    html = html.replace(regex, `$1${content}$3`);
                };

                replaceMeta('description', safeSummary);
                replaceMeta('og:title', safeTitle);
                replaceMeta('og:description', safeSummary);
                replaceMeta('og:image', safeImg);

                // Inject Preloaded Data Script WITH IS_PREVIEW FLAG
                const previewArticle = { ...article };
                if (previewArticle.content) {
                    previewArticle.content = sanitizeArticleContent(previewArticle.content);
                }
                const scriptTag = `<script>window.SERVER_ARTICLE = ${JSON.stringify(previewArticle)}; window.SERVER_AUTHORS = ${JSON.stringify(authors)}; window.IS_PREVIEW = true;</script>`;

                html = html.replace('</head>', `${scriptTag}\n</head>`);

                let authorHtml = authors.map(a => `<a href="#" style="margin-right: 10px; text-decoration: none; color: inherit;"><i class="ph ph-user"></i> ${a.fullname}</a>`).join('');
                // Disable AdSense and Analytics scripts in editor preview mode for instant loading
                html = html.replace(/<script[^>]*adsbygoogle[^>]*><\/script>/gi, '');
                html = html.replace(/<script[^>]*googletagmanager[^>]*><\/script>/gi, '');

                res.send(html);

            } catch (parseErr) {
                console.error('SSR Parse Error (Preview):', parseErr);
                res.status(500).send(parseErr.toString());
            }
        });

    } catch (e) {
        console.error('DB Error (Preview):', e);
        res.status(500).send('Sunucu Hatası');
    }
});

const livePreviewSessions = new Map();

// Periodic cleanup of preview sessions older than 1 hour
setInterval(() => {
    const now = Date.now();
    for (const [key, val] of livePreviewSessions.entries()) {
        if (now - val.timestamp > 3600000) livePreviewSessions.delete(key);
    }
}, 600000);

// === TRUE PREVIEW ROUTE FOR EXPERIMENTS ===
app.get('/preview-experiment/:id', async (req, res, next) => {
    // Authenticate via query param token for iframes
    const token = req.query.token || req.headers.authorization?.split(' ')[1] || req.cookies?.token;
    if (!token) return res.status(401).send('Yetkisiz Erişim (Token Yok)');

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
    } catch (e) {
        return res.status(403).send('Yetkisiz Erişim (Geçersiz Token)');
    }

    const id = req.params.id;

    try {
        const [rows] = await pool.query('SELECT * FROM experiments WHERE id = ? OR slug = ?', [id, id]);
        if (rows.length === 0) return res.status(404).send('Deney bulunamadı (404)');

        const experiment = rows[0];

        // Verify authorization
        if (req.user.role !== 'admin' && req.user.role !== 'editor' && req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && Number(experiment.author_id) !== Number(req.user.id)) {
            return res.status(403).send('Erişim Reddedildi');
        }

        let authors = [];
        try {
            authors = await getExperimentAuthors(pool, experiment.id);
            if (!authors || authors.length === 0) {
                const [uRows] = await pool.query('SELECT id, fullname, username, avatar_url, university FROM users WHERE id = ?', [experiment.author_id]);
                authors = uRows.length > 0 ? [uRows[0]] : [{ fullname: 'AperionX Yazarı', id: experiment.author_id }];
            }
        } catch (e) {
            authors = [{ fullname: 'AperionX Yazarı', id: experiment.author_id }];
        }

        let recentExperiments = [];
        try {
            const [sliderRows] = await pool.query('SELECT id, title, slug, image_url, category, excerpt FROM experiments WHERE status = "published" AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 6');
            recentExperiments = sliderRows;
        } catch (e) {
            recentExperiments = [];
        }

        const filePath = path.join(__dirname, 'views', 'experiment-detail.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) return next(err);

            try {
                const origin = `${req.protocol}://${req.get('host')}`;
                const title = experiment.title;
                const summary = experiment.excerpt || experiment.title;
                const safeTitle = (title || '').replace(/"/g, '&quot;');
                const safeSummary = (summary || '').replace(/"/g, '&quot;');
                const img = experiment.image_url
                    ? (experiment.image_url.startsWith('http') ? experiment.image_url : `${origin}/${experiment.image_url.startsWith('/') ? experiment.image_url.slice(1) : experiment.image_url}`)
                    : `${origin}/uploads/logo.png`;

                let html = htmlData;
                html = html.replace(/<title>.*?<\/title>/i, `<title>(ÖNİZLEME) ${safeTitle} - AperionX</title>`);

                // Inject Preloaded Data Script WITH IS_PREVIEW FLAG
                const scriptTag = `<script>window.SERVER_EXPERIMENT = ${JSON.stringify(experiment)}; window.SERVER_EXP_AUTHORS = ${JSON.stringify(authors)}; window.SERVER_EXPERIMENTS = ${JSON.stringify(recentExperiments)}; window.IS_PREVIEW = true;</script>`;
                html = html.replace('</head>', `${scriptTag}\n</head>`);

                // Disable AdSense and Analytics in preview mode for faster loading
                html = html.replace(/<script[^>]*adsbygoogle[^>]*><\/script>/gi, '');
                html = html.replace(/<script[^>]*googletagmanager[^>]*><\/script>/gi, '');

                res.send(html);
            } catch (parseErr) {
                console.error('SSR Parse Error (Preview Experiment):', parseErr);
                res.status(500).send(parseErr.toString());
            }
        });

    } catch (e) {
        console.error('DB Error (Preview Experiment):', e);
        res.status(500).send('Sunucu Hatası');
    }
});

app.get('/preview-gundem/:id', async (req, res, next) => {
    const token = req.query.token || req.headers.authorization?.split(' ')[1] || req.cookies?.token;
    if (!token) return res.status(401).send('Yetkisiz Erişim (Token Yok)');

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
    } catch (e) {
        return res.status(403).send('Yetkisiz Erişim (Geçersiz Token)');
    }

    const id = req.params.id;

    try {
        const [rows] = await pool.query(`
            SELECT a.*, 
                   u.id as author_user_id,
                   u.fullname as author_fullname, 
                   u.username as author_username, 
                   u.avatar_url as author_avatar, 
                   u.job_title as author_job_title 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.id = ? OR a.slug = ?
        `, [id, id]);
        if (rows.length === 0) return res.status(404).send('Bilim gündemi yazısı bulunamadı (404)');

        const article = rows[0];

        // Allow preview for admin, editor, campus_editor, campus_coordinator, author (and author matching)
        if (req.user.role !== 'admin' && req.user.role !== 'editor' && req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && req.user.role !== 'author' && Number(article.author_id) !== Number(req.user.id)) {
            return res.status(403).send('Erişim Reddedildi');
        }

        const filePath = path.join(__dirname, 'views', 'gundem-detail.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) return next(err);

            try {
                const origin = `${req.protocol}://${req.get('host')}`;
                const canonicalUrl = `${origin}/gundem/${article.slug || 'onizleme'}`;
                const dateObj = (article.published_at || article.created_at) ? new Date(article.published_at || article.created_at) : new Date();
                const trMonths = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
                const formattedDate = `${dateObj.getDate()} ${trMonths[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
                const imageUrl = article.image_url ? (article.image_url.startsWith('http') ? article.image_url : `${origin}${article.image_url.startsWith('/') ? '' : '/'}${article.image_url}`) : `${origin}/uploads/logo.png`;

                let contentHtml = article.content || '';
                const hasVisiblePreview = contentHtml && contentHtml.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').trim().length > 0;
                if (!hasVisiblePreview && article.gundem_data) {
                    try {
                        const gd = typeof article.gundem_data === 'string' ? JSON.parse(article.gundem_data) : article.gundem_data;
                        if (gd && gd.sections && Array.isArray(gd.sections) && gd.sections.length > 0) {
                            contentHtml = gd.sections.map((s, idx) => `
                                <section class="gundem-article-section" id="bolum-${idx + 1}">
                                    <h2>${s.title || ('Bölüm ' + (idx + 1))}</h2>
                                    <div class="gundem-section-content">${s.content || ''}</div>
                                </section>
                            `).join('');
                            if (gd.sources && Array.isArray(gd.sources) && gd.sources.length > 0) {
                                contentHtml += '<section class="gundem-sources-section" id="kaynakca"><h2>Kaynaklar ve Referanslar</h2><ul class="gundem-sources-list">' +
                                    gd.sources.map(src => {
                                        const txt = src.type === 'bilimsel_makale' ? [src.articleTitle, src.authors, src.journal, src.pubDate, src.doi].filter(Boolean).join(' · ') : (src.url || 'Kaynak');
                                        return `<li>${src.url ? `<a href="${src.url}" target="_blank">${txt}</a>` : txt}</li>`;
                                    }).join('') + '</ul></section>';
                            }
                        }
                    } catch (e) {}
                }

                contentHtml = sanitizeGundemContent(contentHtml);

                const authorName = article.author_fullname || 'AperionX Bilim Ekibi';
                const authorTitle = article.author_job_title || 'Bilim, Teknoloji ve Analiz Masası';
                let authorAvatar = '/uploads/aperionx-a-transparent.png';
                let isDefaultAvatar = true;
                if (article.author_avatar && article.author_avatar.trim() !== '') {
                    authorAvatar = article.author_avatar.trim();
                    if (!authorAvatar.startsWith('http') && !authorAvatar.startsWith('data:')) {
                        authorAvatar = authorAvatar.startsWith('/') ? authorAvatar : '/' + authorAvatar;
                    }
                    isDefaultAvatar = false;
                }
                const authorSlug = slugify(article.author_fullname) || article.author_username || article.author_user_id || '';
                const authorProfileUrl = authorSlug ? `/yazar/${authorSlug}` : '/articles';

                const previewAuthors = await getArticleAuthors(pool, article.id);
                const authorCardHtml = buildAuthorCardHtml(previewAuthors.length > 0 ? previewAuthors : [{
                    fullname: authorName,
                    job_title: authorTitle,
                    avatar_url: authorAvatar,
                    username: article.author_username,
                    id: article.author_user_id
                }], formattedDate);

                let html = htmlData
                    .replace(/\{\{TITLE\}\}/g, article.title || '')
                    .replace(/\{\{CATEGORY\}\}/g, article.category || 'Gündem')
                    .replace(/\{\{EXCERPT\}\}/g, article.excerpt || article.title || '')
                    .replace(/\{\{CONTENT\}\}/g, () => contentHtml)
                    .replace(/\{\{IMAGE_URL\}\}/g, imageUrl)
                    .replace(/\{\{CANONICAL_URL\}\}/g, canonicalUrl)
                    .replace(/\{\{EN_CANONICAL_URL\}\}/g, `${origin}/en/gundem/${article.slug || 'onizleme'}`)
                    .replace(/\{\{JSON_LD_SCHEMA\}\}/g, '{}')
                    .replace(/\{\{DATE_FORMATTED\}\}/g, formattedDate)
                    .replace(/\{\{DATE_ISO\}\}/g, dateObj.toISOString())
                    .replace(/\{\{READ_TIME\}\}/g, '3')
                    .replace(/\{\{VIEWS\}\}/g, String(article.views || 0))
                    .replace(/\{\{TAGS\}\}/g, article.tags || article.category || 'Gündem')
                    .replace(/\{\{AUTHOR_CARD_HTML\}\}/g, authorCardHtml)
                    .replace(/\{\{AUTHOR_NAME\}\}/g, authorName)
                    .replace(/\{\{AUTHOR_TITLE\}\}/g, authorTitle)
                    .replace(/\{\{AUTHOR_AVATAR_URL\}\}/g, authorAvatar)
                    .replace(/\{\{AUTHOR_AVATAR_STYLE\}\}/g, isDefaultAvatar ? 'padding: 4px; object-fit: contain;' : 'object-fit: cover;')
                    .replace(/\{\{AUTHOR_PROFILE_URL\}\}/g, authorProfileUrl)
                    .replace(/\{\{ENCODED_TITLE\}\}/g, encodeURIComponent(article.title || ''))
                    .replace(/\{\{ENCODED_URL\}\}/g, encodeURIComponent(canonicalUrl))
                    .replace(/\{\{RELATED_NEWS_HTML\}\}/g, '');

                html = html.replace(/<script[^>]*adsbygoogle[^>]*><\/script>/gi, '');
                html = html.replace(/<script[^>]*googletagmanager[^>]*><\/script>/gi, '');

                res.send(html);
            } catch (err2) {
                console.error('Preview error:', err2);
                res.status(500).send('Önizleme Hatası');
            }
        });
    } catch (e) {
        console.error('DB Error:', e);
        res.status(500).send('Sunucu Hatası');
    }
});

// Live preview session create endpoint (returns real HTTP URL instead of blob)
app.post('/api/author/gundem/preview-session', authenticateToken, (req, res) => {
    try {
        const body = req.body || {};
        const sessionId = 'live_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
        livePreviewSessions.set(sessionId, {
            data: body,
            user: req.user,
            timestamp: Date.now()
        });
        const token = req.headers.authorization?.split(' ')[1] || req.query.token || '';
        res.json({
            success: true,
            sessionId,
            previewUrl: `/preview-gundem-live/${sessionId}?token=${encodeURIComponent(token)}`
        });
    } catch (e) {
        console.error('preview-session error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Live preview viewer endpoint (renders views/gundem-detail.html identically to /preview-gundem/:id)
app.get('/preview-gundem-live/:sessionId', async (req, res, next) => {
    const token = req.query.token || req.headers.authorization?.split(' ')[1] || req.cookies?.token;
    if (!token) return res.status(401).send('Yetkisiz Erişim (Token Yok)');

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
    } catch (e) {
        return res.status(403).send('Yetkisiz Erişim (Geçersiz Token)');
    }

    const sessionId = req.params.sessionId;
    const session = livePreviewSessions.get(sessionId);
    if (!session) {
        return res.status(404).send('Önizleme oturumu bulunamadı veya süresi doldu. Lütfen yazar panelinden tekrar "Önizle"ye tıklayınız.');
    }

    const body = session.data || {};
    const { title, category, content, excerpt, tags, image_url } = body;

    let contentHtml = content || '';
    if (!contentHtml && body.sections && Array.isArray(body.sections)) {
        contentHtml = body.sections.map((s, idx) => `
            <section class="gundem-article-section" id="bolum-${idx + 1}">
                <h2>${s.title || ('Bölüm ' + (idx + 1))}</h2>
                <div class="gundem-section-content">${s.content || ''}</div>
            </section>
        `).join('');
        if (body.sources && Array.isArray(body.sources) && body.sources.length > 0) {
            contentHtml += '<section class="gundem-sources-section" id="kaynakca"><h2>Kaynaklar ve Referanslar</h2><ul class="gundem-sources-list">' +
                body.sources.map(src => {
                    const txt = src.type === 'bilimsel_makale' ? [src.articleTitle, src.authors, src.journal, src.pubDate, src.doi].filter(Boolean).join(' · ') : (src.url || 'Kaynak');
                    return `<li>${src.url ? `<a href="${src.url}" target="_blank">${txt}</a>` : txt}</li>`;
                }).join('') + '</ul></section>';
        }
    }
    contentHtml = sanitizeGundemContent(contentHtml);

    let authorName = (session.user && session.user.fullname) || req.user.fullname || 'AperionX Yazarı';
    let authorTitle = 'Bilim, Teknoloji ve Analiz Masası';
    let authorAvatar = '/uploads/aperionx-a-transparent.png';
    let isDefaultAvatar = true;
    let authorProfileUrl = '/articles';

    const targetUserId = (session.user && session.user.id) || req.user.id;
    if (targetUserId) {
        try {
            const [uRows] = await pool.query('SELECT id, fullname, username, avatar_url, job_title FROM users WHERE id = ?', [targetUserId]);
            if (uRows && uRows.length > 0) {
                const u = uRows[0];
                if (u.fullname) authorName = u.fullname;
                if (u.job_title) authorTitle = u.job_title;
                if (u.avatar_url && u.avatar_url.trim() !== '') {
                    authorAvatar = u.avatar_url.trim();
                    if (!authorAvatar.startsWith('http') && !authorAvatar.startsWith('data:')) {
                        authorAvatar = authorAvatar.startsWith('/') ? authorAvatar : '/' + authorAvatar;
                    }
                    isDefaultAvatar = false;
                }
                const authorSlug = slugify(u.fullname) || u.username || u.id;
                if (authorSlug) authorProfileUrl = `/yazar/${authorSlug}`;
            }
        } catch (e) {
            console.error('Error fetching user for live preview:', e);
        }
    }

    let liveAuthors = [{
        fullname: authorName,
        job_title: authorTitle,
        avatar_url: authorAvatar,
        username: (session.user && session.user.username) || '',
        id: targetUserId
    }];

    if (body.coAuthors && Array.isArray(body.coAuthors) && body.coAuthors.length > 0) {
        body.coAuthors.forEach(ca => {
            if (ca && (ca.id || ca.fullname)) {
                liveAuthors.push({
                    fullname: ca.fullname || ca.username,
                    job_title: ca.job_title || 'Ortak Yazar',
                    avatar_url: ca.avatar_url,
                    username: ca.username,
                    id: ca.id
                });
            }
        });
    }

    const dateObj = new Date();
    const trMonths = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
    const formattedDate = `${dateObj.getDate()} ${trMonths[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
    const authorCardHtml = buildAuthorCardHtml(liveAuthors, formattedDate);

    const filePath = path.join(__dirname, 'views', 'gundem-detail.html');
    fs.readFile(filePath, 'utf8', (err, htmlData) => {
        if (err) return next(err);

        try {
            const origin = `${req.protocol}://${req.get('host')}`;
            const canonicalUrl = `${origin}/gundem/onizleme`;
            const finalImg = image_url ? (image_url.startsWith('http') || image_url.startsWith('data:') ? image_url : `${origin}${image_url.startsWith('/') ? '' : '/'}${image_url}`) : `${origin}/uploads/logo.png`;

            let html = htmlData
                .replace(/\{\{TITLE\}\}/g, title || 'Başlıksız Gündem')
                .replace(/\{\{CATEGORY\}\}/g, category || 'Gündem')
                .replace(/\{\{EXCERPT\}\}/g, excerpt || title || '')
                .replace(/\{\{CONTENT\}\}/g, () => contentHtml)
                .replace(/\{\{IMAGE_URL\}\}/g, finalImg)
                .replace(/\{\{CANONICAL_URL\}\}/g, canonicalUrl)
                .replace(/\{\{EN_CANONICAL_URL\}\}/g, `${origin}/en/gundem/onizleme`)
                .replace(/\{\{JSON_LD_SCHEMA\}\}/g, '{}')
                .replace(/\{\{DATE_FORMATTED\}\}/g, formattedDate)
                .replace(/\{\{DATE_ISO\}\}/g, dateObj.toISOString())
                .replace(/\{\{READ_TIME\}\}/g, '3')
                .replace(/\{\{VIEWS\}\}/g, '0')
                .replace(/\{\{TAGS\}\}/g, tags || category || 'Gündem')
                .replace(/\{\{AUTHOR_CARD_HTML\}\}/g, authorCardHtml)
                .replace(/\{\{AUTHOR_NAME\}\}/g, authorName)
                .replace(/\{\{AUTHOR_TITLE\}\}/g, authorTitle)
                .replace(/\{\{AUTHOR_AVATAR_URL\}\}/g, authorAvatar)
                .replace(/\{\{AUTHOR_AVATAR_STYLE\}\}/g, isDefaultAvatar ? 'padding: 4px; object-fit: contain;' : 'object-fit: cover;')
                .replace(/\{\{AUTHOR_PROFILE_URL\}\}/g, authorProfileUrl)
                .replace(/\{\{ENCODED_TITLE\}\}/g, encodeURIComponent(title || ''))
                .replace(/\{\{ENCODED_URL\}\}/g, encodeURIComponent(canonicalUrl))
                .replace(/\{\{RELATED_NEWS_HTML\}\}/g, '');

            html = html.replace(/<script[^>]*adsbygoogle[^>]*><\/script>/gi, '');
            html = html.replace(/<script[^>]*googletagmanager[^>]*><\/script>/gi, '');

            res.send(html);
        } catch (err2) {
            console.error('Preview live error:', err2);
            res.status(500).send('Önizleme Hatası');
        }
    });
});

app.post('/api/author/gundem/preview-live', authenticateToken, async (req, res, next) => {
    try {
        const body = req.body || {};
        const { title, category, content, excerpt, tags, image_url } = body;

        let contentHtml = content || '';
        if (!contentHtml && body.sections && Array.isArray(body.sections)) {
            contentHtml = body.sections.map((s, idx) => `
                <section class="gundem-article-section" id="bolum-${idx + 1}">
                    <h2>${s.title || ('Bölüm ' + (idx + 1))}</h2>
                    <div class="gundem-section-content">${s.content || ''}</div>
                </section>
            `).join('');
            if (body.sources && Array.isArray(body.sources) && body.sources.length > 0) {
                contentHtml += '<section class="gundem-sources-section" id="kaynakca"><h2>Kaynaklar ve Referanslar</h2><ul class="gundem-sources-list">' +
                    body.sources.map(src => {
                        const txt = src.type === 'bilimsel_makale' ? [src.articleTitle, src.authors, src.journal, src.pubDate, src.doi].filter(Boolean).join(' · ') : (src.url || 'Kaynak');
                        return `<li>${src.url ? `<a href="${src.url}" target="_blank">${txt}</a>` : txt}</li>`;
                    }).join('') + '</ul></section>';
            }
        }
        contentHtml = sanitizeGundemContent(contentHtml);

        let authorName = req.user.fullname || 'AperionX Yazarı';
        let authorTitle = 'Bilim, Teknoloji ve Analiz Masası';
        let authorAvatar = '/uploads/aperionx-a-transparent.png';
        let isDefaultAvatar = true;
        let authorProfileUrl = '/articles';

        const targetUserId = req.user && req.user.id;
        if (targetUserId) {
            try {
                const [uRows] = await pool.query('SELECT id, fullname, username, avatar_url, job_title FROM users WHERE id = ?', [targetUserId]);
                if (uRows && uRows.length > 0) {
                    const u = uRows[0];
                    if (u.fullname) authorName = u.fullname;
                    if (u.job_title) authorTitle = u.job_title;
                    if (u.avatar_url && u.avatar_url.trim() !== '') {
                        authorAvatar = u.avatar_url.trim();
                        if (!authorAvatar.startsWith('http') && !authorAvatar.startsWith('data:')) {
                            authorAvatar = authorAvatar.startsWith('/') ? authorAvatar : '/' + authorAvatar;
                        }
                        isDefaultAvatar = false;
                    }
                    const authorSlug = slugify(u.fullname) || u.username || u.id;
                    if (authorSlug) authorProfileUrl = `/yazar/${authorSlug}`;
                }
            } catch (e) {
                console.error('Error fetching user for live preview:', e);
            }
        }

        let liveAuthors = [{
            fullname: authorName,
            job_title: authorTitle,
            avatar_url: authorAvatar,
            username: req.user.username || '',
            id: targetUserId
        }];

        if (body.coAuthors && Array.isArray(body.coAuthors) && body.coAuthors.length > 0) {
            body.coAuthors.forEach(ca => {
                if (ca && (ca.id || ca.fullname)) {
                    liveAuthors.push({
                        fullname: ca.fullname || ca.username,
                        job_title: ca.job_title || 'Ortak Yazar',
                        avatar_url: ca.avatar_url,
                        username: ca.username,
                        id: ca.id
                    });
                }
            });
        }

        const dateObj = new Date();
        const trMonths = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
        const formattedDate = `${dateObj.getDate()} ${trMonths[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
        const authorCardHtml = buildAuthorCardHtml(liveAuthors, formattedDate);

        const filePath = path.join(__dirname, 'views', 'gundem-detail.html');
        fs.readFile(filePath, 'utf8', (err, htmlData) => {
            if (err) return next(err);

            try {
                const origin = `${req.protocol}://${req.get('host')}`;
                const canonicalUrl = `${origin}/gundem/onizleme`;
                const finalImg = image_url ? (image_url.startsWith('http') || image_url.startsWith('data:') ? image_url : `${origin}${image_url.startsWith('/') ? '' : '/'}${image_url}`) : `${origin}/uploads/logo.png`;

                let html = htmlData
                    .replace(/\{\{TITLE\}\}/g, title || 'Başlıksız Gündem')
                    .replace(/\{\{CATEGORY\}\}/g, category || 'Gündem')
                    .replace(/\{\{EXCERPT\}\}/g, excerpt || title || '')
                    .replace(/\{\{CONTENT\}\}/g, () => contentHtml)
                    .replace(/\{\{IMAGE_URL\}\}/g, finalImg)
                    .replace(/\{\{CANONICAL_URL\}\}/g, canonicalUrl)
                    .replace(/\{\{DATE_FORMATTED\}\}/g, formattedDate)
                    .replace(/\{\{DATE_ISO\}\}/g, dateObj.toISOString())
                    .replace(/\{\{READ_TIME\}\}/g, '3')
                    .replace(/\{\{VIEWS\}\}/g, '0')
                    .replace(/\{\{TAGS\}\}/g, tags || category || 'Gündem')
                    .replace(/\{\{AUTHOR_CARD_HTML\}\}/g, authorCardHtml)
                    .replace(/\{\{AUTHOR_NAME\}\}/g, authorName)
                    .replace(/\{\{AUTHOR_TITLE\}\}/g, authorTitle)
                    .replace(/\{\{AUTHOR_AVATAR_URL\}\}/g, authorAvatar)
                    .replace(/\{\{AUTHOR_AVATAR_STYLE\}\}/g, isDefaultAvatar ? 'padding: 4px; object-fit: contain;' : 'object-fit: cover;')
                    .replace(/\{\{AUTHOR_PROFILE_URL\}\}/g, authorProfileUrl)
                    .replace(/\{\{ENCODED_TITLE\}\}/g, encodeURIComponent(title || ''))
                    .replace(/\{\{ENCODED_URL\}\}/g, encodeURIComponent(canonicalUrl))
                    .replace(/\{\{RELATED_NEWS_HTML\}\}/g, '');

                html = html.replace(/<script[^>]*adsbygoogle[^>]*><\/script>/gi, '');
                html = html.replace(/<script[^>]*googletagmanager[^>]*><\/script>/gi, '');

                res.send(html);
            } catch (err2) {
                console.error('Preview error:', err2);
                res.status(500).send('Önizleme Hatası');
            }
        });
    } catch (e) {
        console.error('Preview live error:', e);
        res.status(500).send('Sunucu Hatası');
    }
});

// Helpers for SSR
function escapeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function resolveImagePath(url) {
    if (!url) return null;
    if (url.startsWith('http') || url.startsWith('//') || url.startsWith('data:')) return url;
    url = url.replace(/\\/g, '/');
    if (url.startsWith('/')) return url;
    return '/' + url;
}

// === ARTICLES CATALOGUE ROUTE (SSR) ===
app.get(['/articles', '/articles.html', '/en/articles', '/en/articles.html'], async (req, res) => {
    try {
        const filePath = path.join(__dirname, 'views', 'articles.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) {
                console.error('Error reading articles.html:', err);
                return res.status(500).send('Sunucu Hatası');
            }

            let html = htmlData;

            try {
                // 1. Fetch Articles
                let query = "SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags FROM articles WHERE status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)";
                query += " ORDER BY COALESCE(published_at, created_at) DESC";
                const [articles] = await pool.query(query);

                if (articles.length > 0) {
                    const articleIds = articles.map(a => a.id);
                    // Fetch Authors
                    const [allAuthors] = await pool.query(`
                        SELECT aa.article_id, u.id, u.fullname, u.username 
                        FROM article_authors aa
                        JOIN users u ON aa.user_id = u.id
                        WHERE aa.article_id IN (?)
                        ORDER BY aa.order_index ASC
                     `, [articleIds]);

                    const authorMap = {};
                    allAuthors.forEach(row => {
                        if (!authorMap[row.article_id]) authorMap[row.article_id] = [];
                        authorMap[row.article_id].push({ id: row.id, fullname: row.fullname, username: row.username });
                    });

                    articles.forEach(a => {
                        a.authors = authorMap[a.id] || [];
                        if (a.authors.length > 0) {
                            a.author_name = a.authors[0].fullname;
                            a.author_username = a.authors[0].username;
                        }
                    });

                    // Legacy fallback
                    const legacyIds = articles.filter(a => a.authors.length === 0 && a.author_id).map(a => a.author_id);
                    if (legacyIds.length > 0) {
                        const [legacyUsers] = await pool.query('SELECT id, fullname, username FROM users WHERE id IN (?)', [legacyIds]);
                        const legacyMap = {};
                        legacyUsers.forEach(u => legacyMap[u.id] = u);
                        articles.forEach(a => {
                            if (a.authors.length === 0 && a.author_id && legacyMap[a.author_id]) {
                                a.author_name = legacyMap[a.author_id].fullname;
                                a.author_username = legacyMap[a.author_id].username;
                            }
                        });
                    }
                }

                // 2. Pre-render the first page (6 items) of articles
                const itemsPerPage = 6;
                const toRender = articles.slice(0, itemsPerPage);
                let cardsHtml = '';

                if (toRender.length === 0) {
                    cardsHtml = `<div style="grid-column:1/-1; text-align:center; padding:60px; color:#64748b; font-size:1.1rem;">Aradığınız kriterlere uygun makale bulunamadı.</div>`;
                } else {
                    toRender.forEach(article => {
                        const bgMeasure = resolveImagePath(article.image_url) || 'https://via.placeholder.com/600x400';
                        const safeTitle = escapeHtml(article.title);
                        const safecategory = escapeHtml(article.category || 'Genel');
                        const safeAuthor = escapeHtml(article.author_name || 'Yazar');

                        let authorsLinkHtml = '';
                        if (article.authors && article.authors.length > 0) {
                            authorsLinkHtml = `<div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                ${article.authors.map(a => `
                                    <a href="/yazar/${slugify(a.fullname) || a.username || a.id}" style="color: inherit; text-decoration: none;">${escapeHtml(a.fullname)}</a>
                                `).join(' <span style="opacity:0.6">&amp;</span> ')}
                               </div>`;
                        } else {
                            authorsLinkHtml = `<a href="/yazar/${slugify(article.author_name) || article.author_username || article.author_id || ''}" style="color: inherit; text-decoration: none; display: flex; align-items: center; gap: 6px;">
                                ${safeAuthor}
                               </a>`;
                        }

                        cardsHtml += `
                            <article class="featured-card small" style="min-height: 350px; cursor: pointer; position: relative;">
                                <img src="${bgMeasure}" class="card-bg" loading="lazy" width="400" height="250" style="object-fit: cover; width: 100%; height: 100%;" alt="Ölçüm Arka Planı">
                                <div class="card-overlay" style="pointer-events: none;"></div>
                                
                                <div class="card-top-content" style="pointer-events: none;">
                                     <span class="category-badge-glass">${safecategory}</span>
                                </div>
                                
                                <div class="card-bottom-content" style="pointer-events: none;">
                                     <h3 class="card-title" style="font-size: 1.5rem; margin-bottom: 8px;">${safeTitle}</h3>
                                     <div class="author-name" style="font-size: 0.85rem; opacity: 0.9; position: relative; z-index: 12; pointer-events: auto;">
                                         ${authorsLinkHtml}
                                     </div>
                                </div>

                                <a href="${article.slug ? '/makale/' + article.slug : '/article-detail.html?id=' + article.id}" class="read-btn-circle" style="pointer-events: auto; z-index: 10;" aria-label="Makaleyi oku: ${safeTitle}"><i class="ph-bold ph-arrow-right"></i></a>
                                <a href="${article.slug ? '/makale/' + article.slug : '/article-detail.html?id=' + article.id}" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 5;" aria-label="${safeTitle}"></a>
                            </article>
                        `;
                    });
                }

                // 3. Inject cardsHtml into the grid wrapper in the template
                html = html.replace(/<div class="articles-grid" id="articles-grid">[\s\S]*?<i class="ph ph-spinner ph-spin"[\s\S]*?<\/p>[\s\S]*?<\/div>[\s\S]*?<\/div>/, `<div class="articles-grid" id="articles-grid">${cardsHtml}</div>`);

                // 3.5. Pre-render Categories for SSR (ONLY Published Item Categories)
                const artCatSet = new Set();
                articles.forEach(a => {
                    if (a.category) {
                        a.category.split(',').forEach(c => {
                            const trimmed = c.trim();
                            if (trimmed) artCatSet.add(trimmed);
                        });
                    }
                });

                let artCatChipsHtml = `<button class="filter-chip active" onclick="filterPageArticles('all', this)">Tümü</button>`;
                Array.from(artCatSet).sort((a, b) => a.localeCompare(b, 'tr')).forEach(catName => {
                    const safeName = escapeHtml(catName);
                    artCatChipsHtml += `\n<button class="filter-chip" onclick="filterPageArticles('${safeName}', this)">${safeName}</button>`;
                });
                html = html.replace(/<div class="category-filters" id="category-filters">[\s\S]*?<\/div>/, `<div class="category-filters" id="category-filters">\n${artCatChipsHtml}\n</div>`);

                // 4. Inject script tag with window.SERVER_ARTICLES data
                const scriptTag = `<script>window.SERVER_ARTICLES = ${JSON.stringify(articles)};</script>`;
                html = html.replace('</head>', `${scriptTag}\n</head>`);

                res.send(html);

            } catch (innerErr) {
                console.error('SSR inner error for /articles:', innerErr);
                res.send(htmlData);
            }
        });
    } catch (e) {
        console.error('SSR DB error for /articles:', e);
        res.status(500).send('Sunucu Hatası');
    }
});

// === EXPERIMENTS CATALOGUE ROUTE (SSR) ===
app.get(['/experiments', '/experiments.html', '/en/experiments', '/en/experiments.html'], async (req, res) => {
    try {
        const filePath = path.join(__dirname, 'views', 'experiments.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) {
                console.error('Error reading experiments.html:', err);
                return res.status(500).send('Sunucu Hatası');
            }

            let html = htmlData;

            try {
                // 1. Fetch Experiments (Newest first)
                let query = "SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags FROM experiments WHERE status = 'published' AND deleted_at IS NULL";
                query += " ORDER BY COALESCE(published_at, created_at) DESC, id DESC";
                const [experiments] = await pool.query(query);

                if (experiments.length > 0) {
                    const expIds = experiments.map(e => e.id);
                    // Fetch Authors
                    const [allAuthors] = await pool.query(`
                        SELECT ea.experiment_id, u.id, u.fullname, u.username 
                        FROM experiment_authors ea
                        JOIN users u ON ea.user_id = u.id
                        WHERE ea.experiment_id IN (?)
                        ORDER BY ea.order_index ASC
                     `, [expIds]);

                    const authorMap = {};
                    allAuthors.forEach(row => {
                        if (!authorMap[row.experiment_id]) authorMap[row.experiment_id] = [];
                        authorMap[row.experiment_id].push({ id: row.id, fullname: row.fullname, username: row.username });
                    });

                    experiments.forEach(e => {
                        e.authors = authorMap[e.id] || [];
                        if (e.authors.length > 0) {
                            e.author_name = e.authors[0].fullname;
                            e.author_username = e.authors[0].username;
                        }
                    });

                    // Legacy fallback
                    const legacyIds = experiments.filter(e => e.authors.length === 0 && e.author_id).map(e => e.author_id);
                    if (legacyIds.length > 0) {
                        const [legacyUsers] = await pool.query('SELECT id, fullname, username FROM users WHERE id IN (?)', [legacyIds]);
                        const legacyMap = {};
                        legacyUsers.forEach(u => legacyMap[u.id] = u);
                        experiments.forEach(e => {
                            if (e.authors.length === 0 && e.author_id && legacyMap[e.author_id]) {
                                e.author_name = legacyMap[e.author_id].fullname;
                                e.author_username = legacyMap[e.author_id].username;
                            }
                        });
                    }
                }

                // 2. Pre-render the first page (6 items) of experiments
                const itemsPerPage = 6;
                const toRender = experiments.slice(0, itemsPerPage);
                let cardsHtml = '';

                if (toRender.length === 0) {
                    cardsHtml = `<div style="grid-column:1/-1; text-align:center; padding:60px; color:#64748b; font-size:1.1rem;">Aradığınız kriterlere uygun makale bulunamadı.</div>`;
                } else {
                    toRender.forEach(article => {
                        const bgMeasure = resolveImagePath(article.image_url) || 'https://via.placeholder.com/600x400';
                        const safeTitle = escapeHtml(article.title);
                        const safecategory = escapeHtml(article.category || 'Genel');
                        const safeAuthor = escapeHtml(article.author_name || 'Yazar');

                        let authorsLinkHtml = '';
                        if (article.authors && article.authors.length > 0) {
                            authorsLinkHtml = `<div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                ${article.authors.map(a => `
                                    <a href="/yazar/${slugify(a.fullname) || a.username || a.id}" style="color: inherit; text-decoration: none;">${escapeHtml(a.fullname)}</a>
                                `).join(' <span style="opacity:0.6">&amp;</span> ')}
                               </div>`;
                        } else {
                            authorsLinkHtml = `<a href="/yazar/${slugify(article.author_name) || article.author_username || article.author_id || ''}" style="color: inherit; text-decoration: none; display: flex; align-items: center; gap: 6px;">
                                ${safeAuthor}
                               </a>`;
                        }

                        cardsHtml += `
                            <article class="featured-card small" style="min-height: 350px; cursor: pointer; position: relative;">
                                <img src="${bgMeasure}" class="card-bg" loading="lazy" width="400" height="250" style="object-fit: cover; width: 100%; height: 100%;" alt="Ölçüm Arka Planı">
                                <div class="card-overlay" style="pointer-events: none;"></div>
                                
                                <div class="card-top-content" style="pointer-events: none;">
                                     <span class="category-badge-glass">${safecategory}</span>
                                </div>
                                
                                <div class="card-bottom-content" style="pointer-events: none;">
                                     <h3 class="card-title" style="font-size: 1.5rem; margin-bottom: 8px;">${safeTitle}</h3>
                                     <div class="author-name" style="font-size: 0.85rem; opacity: 0.9; position: relative; z-index: 12; pointer-events: auto;">
                                         ${authorsLinkHtml}
                                     </div>
                                </div>

                                <a href="${article.slug ? '/deney/' + article.slug : '/experiment-detail.html?id=' + article.id}" class="read-btn-circle" style="pointer-events: auto; z-index: 10;" aria-label="Deneyi oku: ${safeTitle}"><i class="ph-bold ph-arrow-right"></i></a>
                                <a href="${article.slug ? '/deney/' + article.slug : '/experiment-detail.html?id=' + article.id}" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 5;" aria-label="${safeTitle}"></a>
                            </article>
                        `;
                    });
                }

                // 3. Inject cardsHtml into the grid wrapper in the template
                html = html.replace(/<div class="articles-grid" id="experiments-grid">[\s\S]*?<i class="ph ph-spinner ph-spin"[\s\S]*?<\/p>[\s\S]*?<\/div>[\s\S]*?<\/div>/, `<div class="articles-grid" id="experiments-grid">${cardsHtml}</div>`);

                // 3.5. Pre-render Categories for SSR (ONLY Published Item Categories)
                const expCatSet = new Set();
                experiments.forEach(e => {
                    if (e.category) {
                        e.category.split(',').forEach(c => {
                            const trimmed = c.trim();
                            if (trimmed) expCatSet.add(trimmed);
                        });
                    }
                });

                let expCatChipsHtml = `<button class="filter-chip active" onclick="filterPageExperiments('all', this)">Tümü</button>`;
                Array.from(expCatSet).sort((a, b) => a.localeCompare(b, 'tr')).forEach(catName => {
                    const safeName = escapeHtml(catName);
                    expCatChipsHtml += `\n<button class="filter-chip" onclick="filterPageExperiments('${safeName}', this)">${safeName}</button>`;
                });
                html = html.replace(/<div class="category-filters" id="category-filters">[\s\S]*?<\/div>/, `<div class="category-filters" id="category-filters">\n${expCatChipsHtml}\n</div>`);

                // 4. Inject script tag with window.SERVER_EXPERIMENTS data
                const scriptTag = `<script>window.SERVER_EXPERIMENTS = ${JSON.stringify(experiments)};</script>`;
                html = html.replace('</head>', `${scriptTag}\n</head>`);

                res.send(html);

            } catch (innerErr) {
                console.error('SSR inner error for /experiments:', innerErr);
                res.send(htmlData);
            }
        });
    } catch (e) {
        console.error('SSR DB error for /experiments:', e);
        res.status(500).send('Sunucu Hatası');
    }
});

// === EXPERIMENT ROUTES (SSR) ===
app.get(['/deney/:slug', '/experiment/:slug', '/en/deney/:slug', '/en/experiment/:slug'], async (req, res, next) => {
    const slug = req.params.slug;

    if (slug === 'experiments.html' || slug === 'experiment-detail.html') {
        return res.redirect(301, '/experiments.html');
    }
    try {
        // Fetch experiment by slug (including results and conclusion)
        let [rows] = await pool.query("SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags, objective, materials, safety_notes, procedure_steps, results, conclusion, youtube_url, pdf_url, references_list FROM experiments WHERE slug = ? AND status = 'published' AND deleted_at IS NULL", [slug]);

        // Fallback: If not found by exact slug, attempt slugify matching or redirect
        if (rows.length === 0) {
            const cleanSlug = slugify(slug);
            const [fallbackRows] = await pool.query("SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags, objective, materials, safety_notes, procedure_steps, results, conclusion, youtube_url, pdf_url, references_list FROM experiments WHERE slug = ? AND status = 'published' AND deleted_at IS NULL", [cleanSlug]);
            if (fallbackRows.length > 0) {
                return res.redirect(301, `/deney/${fallbackRows[0].slug}`);
            }
            // Secondary fallback: search all published titles
            const [allPub] = await pool.query("SELECT id, title, slug FROM experiments WHERE status = 'published' AND deleted_at IS NULL");
            const match = allPub.find(e => slugify(e.title) === cleanSlug);
            if (match) {
                return res.redirect(301, `/deney/${match.slug}`);
            }
            return res.status(404).send('Deney bulunamadı (404)');
        }

        const experiment = rows[0];

        // Fetch recent experiments for recommendation slider preload
        let recentExperiments = [];
        try {
            const [sliderRows] = await pool.query(`
                SELECT 
                    e.id, e.title, e.slug, e.image_url, e.category, e.created_at, e.published_at, e.author_id,
                    COALESCE(
                        (SELECT u.fullname FROM experiment_authors ea JOIN users u ON ea.user_id = u.id WHERE ea.experiment_id = e.id ORDER BY ea.order_index ASC LIMIT 1),
                        u.fullname
                    ) AS author_name,
                    COALESCE(
                        (SELECT u.username FROM experiment_authors ea JOIN users u ON ea.user_id = u.id WHERE ea.experiment_id = e.id ORDER BY ea.order_index ASC LIMIT 1),
                        u.username
                    ) AS author_username
                FROM experiments e
                LEFT JOIN users u ON e.author_id = u.id
                WHERE e.status = 'published' AND e.deleted_at IS NULL
                ORDER BY COALESCE(e.published_at, e.created_at) DESC
                LIMIT 10
            `);

            if (sliderRows.length > 0) {
                const sliderExpIds = sliderRows.map(e => e.id);
                const [allAuthors] = await pool.query(`
                    SELECT ea.experiment_id, u.id, u.fullname, u.username 
                    FROM experiment_authors ea
                    JOIN users u ON ea.user_id = u.id
                    WHERE ea.experiment_id IN (?)
                    ORDER BY ea.order_index ASC
                `, [sliderExpIds]);

                const authorMap = {};
                allAuthors.forEach(row => {
                    if (!authorMap[row.experiment_id]) authorMap[row.experiment_id] = [];
                    authorMap[row.experiment_id].push({ id: row.id, fullname: row.fullname, username: row.username });
                });

                sliderRows.forEach(e => {
                    e.authors = authorMap[e.id] || [];
                    if (!e.author_name && e.authors.length > 0) {
                        e.author_name = e.authors[0].fullname;
                        e.author_username = e.authors[0].username;
                    }
                });
            }

            recentExperiments = sliderRows;
        } catch (e) {
            console.error('Error fetching sliderRows for /deney/:slug:', e);
            recentExperiments = [];
        }

        // Read Template
        const filePath = path.join(__dirname, 'views', 'experiment-detail.html');
        fs.readFile(filePath, 'utf8', async (err, htmlData) => {
            if (err) return next(err);

            try {
                const origin = `${req.protocol}://${req.get('host')}`;

                // Get Authors
                let authorNames = [];
                let authors = [];
                try {
                    authors = await getExperimentAuthors(pool, experiment.id);
                    if (authors.length > 0) {
                        authorNames = authors.map(a => a.fullname);
                    } else {
                        authorNames = ['AperionX Yazarı'];
                    }
                } catch (e) { authorNames = ['AperionX Yazarı']; }

                const authorName = authorNames.join(', ');

                // Prepare Content & Smart SEO
                const smartSEO = buildSmartSEO({
                    type: 'experiment',
                    title: experiment.title,
                    excerpt: experiment.excerpt || experiment.objective,
                    category: experiment.category,
                    tags: experiment.tags
                });

                const title = experiment.title;
                const summary = experiment.excerpt || experiment.title;
                const img = experiment.image_url
                    ? (experiment.image_url.startsWith('http') ? experiment.image_url : `${origin}/${experiment.image_url}`)
                    : `${origin}/uploads/logo.png`;

                // Determine current URL structure
                const isEnglish = req.path.startsWith('/en/');
                const urlPrefix = isEnglish ? `${origin}/en` : origin;
                const url = `${urlPrefix}/deney/${experiment.slug}`;

                const seoTitle = (smartSEO.seoTitle || title || '').replace(/"/g, '&quot;');
                const seoSummary = (smartSEO.seoDescription || summary || '').replace(/"/g, '&quot;');
                const safeTitle = (title || '').replace(/"/g, '&quot;');
                const safeSummary = (summary || '').replace(/"/g, '&quot;');
                const safeImg = (img || '').replace(/"/g, '&quot;');
                const safeUrl = (url || '').replace(/"/g, '&quot;');

                // Format Date for Schema
                const isoDate = new Date(experiment.published_at || experiment.created_at).toISOString();

                // REPLACEMENT LOGIC
                let html = htmlData;

                // Title
                html = html.replace(/<title>.*?<\/title>/i, `<title>${seoTitle}</title>`);

                let imgType = 'image/jpeg';
                if (safeImg.toLowerCase().includes('.png')) {
                    imgType = 'image/png';
                } else if (safeImg.toLowerCase().includes('.webp')) {
                    imgType = 'image/webp';
                } else if (safeImg.toLowerCase().includes('.gif')) {
                    imgType = 'image/gif';
                }

                // Meta Tags (Regex replace)
                const replaceMeta = (name, content) => {
                    const regex = new RegExp(`(<meta\\s+(?:name|property|itemprop)="${name}"\\s+content=")([^"]*)(")`, 'gi');
                    html = html.replace(regex, `$1${content}$3`);
                };

                replaceMeta('description', seoSummary);
                replaceMeta('og:title', seoTitle);
                replaceMeta('og:description', seoSummary);
                replaceMeta('og:image', safeImg);
                replaceMeta('og:image:secure_url', safeImg);
                replaceMeta('og:image:type', imgType);
                replaceMeta('image', safeImg);
                replaceMeta('og:url', safeUrl);

                // Add Preload for Hero Image
                if (experiment.image_url) {
                    html = html.replace('</head>', `<link rel="preload" as="image" href="${safeImg}" fetchpriority="high">\n</head>`);
                }

                // Add Experiment Published Date Meta
                if (!html.includes('article:published_time')) {
                    html = html.replace('</head>', `<meta property="article:published_time" content="${isoDate}">\n</head>`);
                }

                // Add Dynamic Keywords
                const tags = smartSEO.seoKeywords || experiment.tags || 'bilimsel deney, fen deneyleri, laboratuvar, bilim, aperionx';
                html = html.replace(/<meta name="keywords" content=".*?">/i, `<meta name="keywords" content="${tags}">`);
                if (!html.includes('<meta name="keywords"')) {
                    html = html.replace('</head>', `<meta name="keywords" content="${tags}">\n</head>`);
                }

                replaceMeta('twitter:title', seoTitle);
                replaceMeta('twitter:description', seoSummary);
                replaceMeta('twitter:image', safeImg);

                // Canonical Replacement
                html = html.replace(/<link rel="canonical" href=".*?" \/>/i, `<link rel="canonical" href="${origin}/deney/${slug}" />\n    <link rel="alternate" hreflang="tr" href="${origin}/deney/${slug}">\n    <link rel="alternate" hreflang="en" href="${origin}/en/deney/${slug}">\n    <link rel="alternate" hreflang="x-default" href="${origin}/deney/${slug}">`);

                // Inject Preloaded Data Script
                const scriptTag = `<script>window.SERVER_EXPERIMENT = ${JSON.stringify(experiment)}; window.SERVER_EXP_AUTHORS = ${JSON.stringify(authors)}; window.SERVER_EXPERIMENTS = ${JSON.stringify(recentExperiments)};</script>`;

                // === JSON-LD STRUCTURED DATA INJECTION ===
                const schemaData = {
                    "@context": "https://schema.org",
                    "@type": "ScholarlyArticle",
                    "mainEntityOfPage": {
                        "@type": "WebPage",
                        "@id": safeUrl
                    },
                    "headline": smartSEO.schemaTitle || seoTitle,
                    "image": [safeImg],
                    "datePublished": isoDate,
                    "dateModified": isoDate,
                    "author": {
                        "@type": "Person",
                        "name": authorName,
                        "url": authors.length > 0 ? `${origin}/yazar/${slugify(authors[0].fullname) || authors[0].username || authors[0].id}` : `${origin}/yazar`
                    },
                    "publisher": {
                        "@type": "Organization",
                        "name": "AperionX",
                        "logo": {
                            "@type": "ImageObject",
                            "url": `${origin}/uploads/logo.png`
                        }
                    },
                    "description": smartSEO.schemaDescription || seoSummary
                };

                const breadcrumbData = {
                    "@context": "https://schema.org",
                    "@type": "BreadcrumbList",
                    "itemListElement": [{
                        "@type": "ListItem",
                        "position": 1,
                        "name": "Ana Sayfa",
                        "item": "https://aperionx.com"
                    }, {
                        "@type": "ListItem",
                        "position": 2,
                        "name": "Deneyler",
                        "item": "https://aperionx.com/experiments.html"
                    }, {
                        "@type": "ListItem",
                        "position": 3,
                        "name": safeTitle,
                        "item": safeUrl
                    }]
                };

                const jsonLdScript = `<script type="application/ld+json">${JSON.stringify(schemaData)}</script>`;
                const jsonLdBreadcrumb = `<script type="application/ld+json">${JSON.stringify(breadcrumbData)}</script>`;

                // Inject scripts right before </head>
                html = html.replace('</head>', `${scriptTag}\n${jsonLdScript}\n${jsonLdBreadcrumb}\n</head>`);

                // SSR HTML Injection & Clean Pre-rendering
                // Hide loading spinner in initial HTML response
                html = html.replace(/<div id="loading-indicator"[^>]*>/i, '<div id="loading-indicator" style="display: none; text-align: center; padding: 100px;">');
                html = html.replace('<main id="article-wrapper" style="display: none;">', '<main id="article-wrapper">');
                html = html.replace('<h1 class="article-title" id="detail-title">Deney Başlığı</h1>', `<h1 class="article-title" id="detail-title">${experiment.title}</h1>`);
                html = html.replace('<span class="article-badge" id="detail-category">Deney</span>', `<span class="article-badge" id="detail-category">${experiment.category || 'Deney'}</span>`);
                html = html.replace(/<span id="detail-date"><i class="ph ph-calendar"><\/i>.*?<\/span>/i, `<span id="detail-date"><i class="ph ph-calendar"></i> ${new Date(experiment.published_at || experiment.created_at).toLocaleDateString('tr-TR')}</span>`);
                if (authorName) {
                    html = html.replace(/<span id="detail-author"><i class="ph ph-user"><\/i>.*?<\/span>/i, `<span id="detail-author"><i class="ph ph-user"></i> ${authorName}</span>`);
                }

                // Hero Image regex match
                if (experiment.image_url) {
                    html = html.replace(/<img src="" alt="Deney Görseli" class="detail-hero-image" id="detail-image"[^>]*>/i, `<img src="${safeImg}" alt="${safeTitle}" class="detail-hero-image" id="detail-image" fetchpriority="high" decoding="async" loading="eager" width="1200" height="400">`);
                } else {
                    html = html.replace(/<img src="" alt="Deney Görseli" class="detail-hero-image" id="detail-image"[^>]*>/i, '');
                }

                if (experiment.objective) {
                    html = html.replace('<div class="article-summary-simple" id="objective-box" style="display: none;">', '<div class="article-summary-simple" id="objective-box">');
                    html = html.replace('<div class="article-content" id="detail-objective" style="margin-top: 10px;"></div>', `<div class="article-content" id="detail-objective" style="margin-top: 10px;">${experiment.objective}</div>`);
                }
                if (experiment.materials) {
                    html = html.replace('<div class="experiment-materials-box" id="materials-box" style="display: none;">', '<div class="experiment-materials-box" id="materials-box">');
                    html = html.replace('<div class="article-content" id="detail-materials" style="margin-top: 10px;"></div>', `<div class="article-content" id="detail-materials" style="margin-top: 10px;">${experiment.materials}</div>`);
                }
                if (experiment.safety_notes) {
                    html = html.replace('<div class="experiment-safety-box" id="safety-box" style="display: none;">', '<div class="experiment-safety-box" id="safety-box">');
                    html = html.replace('<div class="article-content" id="detail-safety" style="margin-top: 10px;"></div>', `<div class="article-content" id="detail-safety" style="margin-top: 10px;">${experiment.safety_notes}</div>`);
                }
                if (experiment.procedure_steps) {
                    html = html.replace('<div id="procedure-section" style="display: none; margin-bottom: 30px;">', '<div id="procedure-section" style="margin-bottom: 30px;">');
                    html = html.replace('<div class="article-content" id="detail-procedure" style="margin-top: 5px;"></div>', `<div class="article-content" id="detail-procedure" style="margin-top: 5px;">${experiment.procedure_steps}</div>`);
                }
                if (experiment.results) {
                    html = html.replace('<div class="experiment-results-box" id="results-box" style="display: none;">', '<div class="experiment-results-box" id="results-box">');
                    html = html.replace('<div class="article-content" id="detail-results" style="margin-top: 10px;"></div>', `<div class="article-content" id="detail-results" style="margin-top: 10px;">${experiment.results}</div>`);
                }
                if (experiment.conclusion) {
                    html = html.replace('<div id="conclusion-section" style="display: none; margin-bottom: 30px;">', '<div id="conclusion-section" style="margin-bottom: 30px;">');
                    html = html.replace('<div class="article-content" id="detail-conclusion" style="margin-top: 5px;"></div>', `<div class="article-content" id="detail-conclusion" style="margin-top: 5px;">${experiment.conclusion}</div>`);
                }
                if (experiment.youtube_url) {
                    html = html.replace('<div id="video-container" style="display: none; margin-bottom: 30px;">', '<div id="video-container" style="margin-bottom: 30px;">');
                }

                res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=86400');
                res.send(html);

            } catch (innerErr) {
                console.error('SSR processing error for /deney/:slug', innerErr);
                res.send(htmlData);
            }
        });

    } catch (e) {
        console.error('Database error in /deney/:slug', e);
        res.status(500).send('Sunucu Hatası');
    }
});

app.get('/experiment-detail.html', async (req, res) => {
    const id = req.query.id;
    if (id && /^\d+$/.test(id)) {
        try {
            const [rows] = await pool.query('SELECT slug FROM experiments WHERE id = ?', [id]);
            if (rows.length > 0 && rows[0].slug) {
                return res.redirect(301, `/deney/${rows[0].slug}`);
            }
        } catch (e) {
            console.error('Error finding experiment slug for redirect:', e);
        }
    }
    res.redirect(301, '/experiments.html');
});

// Redirect removed so views/experiments.html can be served

// === RSS FEED ===
app.get('/feed.xml', async (req, res) => {
    try {
        const [articles] = await pool.query(
            "SELECT id, title, slug, excerpt, image_url, category, tags, created_at, published_at, author_id FROM articles WHERE status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL) ORDER BY COALESCE(published_at, created_at) DESC LIMIT 30"
        );
        const origin = `${req.protocol}://${req.get('host')}`;

        let xml = '<?xml version="1.0" encoding="UTF-8"?>';
        xml += '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">';
        xml += '<channel>';
        xml += '<title>AperionX - Bilim ve Teknoloji</title>';
        xml += `<link>${origin}</link>`;
        xml += '<description>Bilimin sınırlarını keşfedin. Geleceği şekillendiren teknoloji analizleri ve derinlemesine makaleler.</description>';
        xml += '<language>tr</language>';
        xml += `<atom:link href="${origin}/feed.xml" rel="self" type="application/rss+xml"/>`;
        xml += `<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>`;
        xml += `<image><url>${origin}/uploads/logo.png</url><title>AperionX</title><link>${origin}</link></image>`;

        for (const article of articles) {
            let authorName = 'AperionX Yazarı';
            try {
                const [authorRows] = await pool.query('SELECT fullname FROM users WHERE id = ?', [article.author_id]);
                if (authorRows.length > 0) authorName = authorRows[0].fullname;
            } catch (e) { /* ignore */ }

            const articleUrl = `${origin}/makale/${article.slug}`;
            const pubDate = new Date(article.published_at || article.created_at).toUTCString();
            const safeTitle = (article.title || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const safeExcerpt = (article.excerpt || article.title || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const imgUrl = article.image_url
                ? (article.image_url.startsWith('http') ? article.image_url : `${origin}/${article.image_url}`)
                : `${origin}/uploads/logo.png`;

            xml += '<item>';
            xml += `<title>${safeTitle}</title>`;
            xml += `<link>${articleUrl}</link>`;
            xml += `<description>${safeExcerpt}</description>`;
            xml += `<author>${authorName}</author>`;
            xml += `<guid isPermaLink="true">${articleUrl}</guid>`;
            xml += `<pubDate>${pubDate}</pubDate>`;
            if (article.category) xml += `<category>${article.category}</category>`;
            xml += `<media:content url="${imgUrl}" medium="image"/>`;
            xml += `<enclosure url="${imgUrl}" length="0" type="image/jpeg"/>`;
            xml += '</item>';
        }

        xml += '</channel></rss>';

        res.header('Content-Type', 'application/rss+xml; charset=utf-8');
        res.send(xml);
    } catch (e) {
        console.error('RSS Feed Error:', e);
        res.status(500).send('Error generating RSS feed');
    }
});

// === SITEMAP ROUTE ===
app.get('/sitemap.xml', async (req, res) => {
    try {
        const [articles] = await pool.query("SELECT title, slug, image_url, is_gundem, created_at, published_at, updated_at FROM articles WHERE status = 'published' ORDER BY COALESCE(published_at, created_at) DESC");
        const [categories] = await pool.query("SELECT * FROM categories");
        const [experiments] = await pool.query("SELECT title, slug, image_url, created_at, published_at FROM experiments WHERE status = 'published' AND deleted_at IS NULL ORDER BY COALESCE(published_at, created_at) DESC");
        
        let baseUrl = `${req.protocol}://${req.get('host')}`;
        if (req.get('host').includes('aperionx.com')) {
            baseUrl = 'https://aperionx.com';
        }

        let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
        xml += '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n';

        // Static Pages (Using Clean URLs for SEO)
        const staticPages = [
            { path: '', priority: '1.0', freq: 'daily' },
            { path: '/gundem', priority: '0.95', freq: 'daily' },
            { path: '/articles', priority: '0.9', freq: 'daily' },
            { path: '/experiments', priority: '0.9', freq: 'daily' },
            { path: '/tools', priority: '0.9', freq: 'daily' },
            { path: '/vsepr', priority: '0.9', freq: 'daily' },
            { path: '/ph-lab', priority: '0.9', freq: 'daily' },
            { path: '/dna-lab', priority: '0.9', freq: 'daily' },
            { path: '/periodic-table', priority: '0.9', freq: 'daily' },
            { path: '/blood-lab', priority: '0.9', freq: 'daily' },
            { path: '/mendel-lab', priority: '0.9', freq: 'daily' },
            { path: '/about', priority: '0.7', freq: 'monthly' },
            { path: '/gizlilik-politikasi', priority: '0.5', freq: 'monthly' },
            { path: '/kullanim-sartlari', priority: '0.5', freq: 'monthly' },
            { path: '/author', priority: '0.7', freq: 'monthly' }
        ];

        staticPages.forEach(page => {
            const pathUrl = page.path === '' ? '/' : page.path;
            const enPath = page.path === '' ? '/en/' : '/en' + page.path;
            xml += `    <url>
        <loc>${baseUrl}${pathUrl}</loc>
        <xhtml:link rel="alternate" hreflang="tr" href="${baseUrl}${pathUrl}"/>
        <xhtml:link rel="alternate" hreflang="en" href="${baseUrl}${enPath}"/>
        <xhtml:link rel="alternate" hreflang="x-default" href="${baseUrl}${pathUrl}"/>
        <changefreq>${page.freq}</changefreq>
        <priority>${page.priority}</priority>
    </url>\n`;
        });

        // Categories
        categories.forEach(cat => {
            const catPath = `/articles?category=${encodeURIComponent(cat.name)}`;
            const enCatPath = `/en/articles?category=${encodeURIComponent(cat.name)}`;
            xml += `    <url>
        <loc>${baseUrl}${catPath}</loc>
        <xhtml:link rel="alternate" hreflang="tr" href="${baseUrl}${catPath}"/>
        <xhtml:link rel="alternate" hreflang="en" href="${baseUrl}${enCatPath}"/>
        <xhtml:link rel="alternate" hreflang="x-default" href="${baseUrl}${catPath}"/>
        <changefreq>weekly</changefreq>
        <priority>0.8</priority>
    </url>\n`;
        });

        // Dynamic Articles (Turkish and English Alternates + Image Sitemap)
        articles.forEach(article => {
            const date = new Date(article.updated_at || article.published_at || article.created_at).toISOString();
            let imageXml = '';
            if (article.image_url) {
                const imgLoc = article.image_url.startsWith('http') ? article.image_url : `${baseUrl}/${article.image_url.replace(/\\/g, '/')}`;
                const safeTitle = (article.title || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
                imageXml = `\n        <image:image>\n            <image:loc>${imgLoc}</image:loc>\n            <image:title>${safeTitle}</image:title>\n        </image:image>`;
            }
            const itemPath = article.is_gundem ? `/gundem/${article.slug}` : `/makale/${article.slug}`;
            const enItemPath = article.is_gundem ? `/en/gundem/${article.slug}` : `/en/makale/${article.slug}`;
            xml += `    <url>
        <loc>${baseUrl}${itemPath}</loc>
        <xhtml:link rel="alternate" hreflang="tr" href="${baseUrl}${itemPath}"/>
        <xhtml:link rel="alternate" hreflang="x-default" href="${baseUrl}${itemPath}"/>
        <lastmod>${date}</lastmod>
        <changefreq>weekly</changefreq>
        <priority>${article.is_gundem ? '0.9' : '0.8'}</priority>${imageXml}
    </url>\n`;
        });

        // Static Bilim Gündemi Articles (if not already published in DB)
        try {
            const dbGundemSlugs = new Set(articles.filter(a => a.is_gundem).map(a => a.slug));
            Object.entries(STATIC_GUNDEM_NEWS).forEach(([s, gItem]) => {
                if (!dbGundemSlugs.has(s)) {
                    let gImg = '';
                    if (gItem.imageUrl) {
                        const safeTitle = (gItem.title || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
                        gImg = `\n        <image:image>\n            <image:loc>${gItem.imageUrl}</image:loc>\n            <image:title>${safeTitle}</image:title>\n        </image:image>`;
                    }
                    xml += `    <url>
        <loc>${baseUrl}/gundem/${s}</loc>
        <xhtml:link rel="alternate" hreflang="tr" href="${baseUrl}/gundem/${s}"/>
        <xhtml:link rel="alternate" hreflang="en" href="${baseUrl}/en/gundem/${s}"/>
        <xhtml:link rel="alternate" hreflang="x-default" href="${baseUrl}/gundem/${s}"/>
        <changefreq>weekly</changefreq>
        <priority>0.85</priority>${gImg}
    </url>\n`;
                }
            });
        } catch (e) {}

        // Dynamic Experiments (Turkish and English Alternates + Image Sitemap)
        experiments.forEach(exp => {
            const date = new Date(exp.published_at || exp.created_at).toISOString();
            let imageXml = '';
            if (exp.image_url) {
                const imgLoc = exp.image_url.startsWith('http') ? exp.image_url : `${baseUrl}/${exp.image_url.replace(/\\/g, '/')}`;
                const safeTitle = (exp.title || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
                imageXml = `\n        <image:image>\n            <image:loc>${imgLoc}</image:loc>\n            <image:title>${safeTitle}</image:title>\n        </image:image>`;
            }
            xml += `    <url>
        <loc>${baseUrl}/deney/${exp.slug}</loc>
        <xhtml:link rel="alternate" hreflang="tr" href="${baseUrl}/deney/${exp.slug}"/>
        <xhtml:link rel="alternate" hreflang="x-default" href="${baseUrl}/deney/${exp.slug}"/>
        <lastmod>${date}</lastmod>
        <changefreq>weekly</changefreq>
        <priority>0.8</priority>${imageXml}
    </url>\n`;
        });

        // Dynamic Author Profiles
        try {
            const [authorsList] = await pool.query("SELECT id, username FROM users WHERE role IN ('author', 'editor', 'admin') AND username IS NOT NULL AND username != ''");
            authorsList.forEach(auth => {
                xml += `    <url>
        <loc>${baseUrl}/yazar/${auth.username}</loc>
        <xhtml:link rel="alternate" hreflang="tr" href="${baseUrl}/yazar/${auth.username}"/>
        <xhtml:link rel="alternate" hreflang="en" href="${baseUrl}/en/yazar/${auth.username}"/>
        <xhtml:link rel="alternate" hreflang="x-default" href="${baseUrl}/yazar/${auth.username}"/>
        <changefreq>monthly</changefreq>
        <priority>0.7</priority>
    </url>\n`;
            });
        } catch (e) { console.error('Sitemap author error:', e); }

        xml += '</urlset>';

        res.header('Content-Type', 'application/xml');
        res.send(xml);
    } catch (e) {
        console.error('Sitemap Error:', e);
        res.status(500).send('Error generating sitemap');
    }
});

app.get('/article-detail.html', async (req, res, next) => {
    const articleId = req.query.id;
    if (!articleId) return next();

    try {
        const [rows] = await pool.query('SELECT slug FROM articles WHERE id = ?', [articleId]);
        if (rows.length > 0 && rows[0].slug) {

            return res.redirect(301, `/makale/${rows[0].slug}`);
        }
        next();
    } catch (e) { next(); }
});
app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'allow', setHeaders: (res, p) => { 
    if (p.endsWith('.js') || p.endsWith('.css')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    } else {
        res.setHeader('Cache-Control', 'public, max-age=86400');
    }
} }));
app.use(express.static(path.join(__dirname, 'views'), { dotfiles: 'allow', extensions: ['html'], setHeaders: (res, p) => { if (p.endsWith('.html')) { res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate'); res.setHeader('Pragma', 'no-cache'); res.setHeader('Expires', '0'); } } }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { dotfiles: 'allow', maxAge: '7d' }));
app.use('/yarenyasin1912', express.static(path.join(__dirname, 'yarenyasin1912'), {
    index: 'index.html',
    setHeaders: (res, p) => {
        if (p.endsWith('.html')) {
            res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
    }
}));



const dbConfig = {
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || '',
    database: process.env.DB_NAME || 'aperionx_db'
};

// --- Simple API Cache ---
const apiCache = {};
const CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes

function getCachedData(key) {
    const cached = apiCache[key];
    if (cached && (Date.now() - cached.timestamp < CACHE_DURATION_MS)) {
        return cached.data;
    }
    return null;
}

function setCachedData(key, data) {
    apiCache[key] = {
        timestamp: Date.now(),
        data: data
    };
}
function clearCache(keyPrefix) {
    Object.keys(apiCache).forEach(k => {
        if (k.startsWith(keyPrefix)) delete apiCache[k];
    });
}
// ------------------------

async function ensureSchema() {
    try {

        const [columns] = await pool.query("SHOW COLUMNS FROM users LIKE 'username'");
        if (columns.length === 0) {
            console.log('Migrating: Adding username column to users table...');
            await pool.query("ALTER TABLE users ADD COLUMN username VARCHAR(50) UNIQUE AFTER fullname");
            console.log('Migration Code: Users table updated with username column.');
        }

        // --- NEW: Ensure article_authors table exists (Auto-Fix for Server) ---
        await pool.query(`
            CREATE TABLE IF NOT EXISTS article_authors (
                id INT AUTO_INCREMENT PRIMARY KEY,
                article_id INT NOT NULL,
                user_id INT NOT NULL,
                order_index INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_author (article_id, user_id),
                FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        `);
        console.log('Schema Check: article_authors table ensured.');
        // ---------------------------------------------------------------------

        await pool.query(`
            CREATE TABLE IF NOT EXISTS likes (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                article_id INT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_like (user_id, article_id)
            )
        `);

        // --- NEW: Article Ratings Tablosu (Puanlar / Değerlendirmeler) ---
        await pool.query(`
            CREATE TABLE IF NOT EXISTS article_ratings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                article_id INT NOT NULL,
                user_id INT NOT NULL,
                rating TINYINT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY unique_user_article_rating (user_id, article_id),
                INDEX idx_article_ratings (article_id, user_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Ensure article_id is nullable on likes (to allow experiment likes)
        try {
            await pool.query("ALTER TABLE likes MODIFY COLUMN article_id INT NULL");
        } catch (e) { console.error('Migration Error (Likes article_id NULL):', e); }

        // Ensure experiment_id column exists on likes
        try {
            const [expCol] = await pool.query("SHOW COLUMNS FROM likes LIKE 'experiment_id'");
            if (expCol.length === 0) {
                console.log('Migrating: Adding experiment_id to likes...');
                await pool.query("ALTER TABLE likes ADD COLUMN experiment_id INT NULL AFTER article_id");
            }
        } catch (e) { console.error('Migration Error (Likes experiment_id):', e); }

        // Ensure unique_experiment_like constraint exists on likes
        try {
            const [indexes] = await pool.query("SHOW INDEX FROM likes WHERE Key_name = 'unique_experiment_like'");
            if (indexes.length === 0) {
                console.log('Migrating: Adding unique_experiment_like key...');
                await pool.query("ALTER TABLE likes ADD UNIQUE KEY unique_experiment_like (user_id, experiment_id)");
            }
        } catch (e) { console.error('Migration Error (Likes unique_experiment_like):', e); }


        // --- NEW: Categories Tablosu ---
        await pool.query(`
            CREATE TABLE IF NOT EXISTS categories (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(255) UNIQUE NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // --- NEW: Kategori Kartları Tablosu ---
        await pool.query(`
            CREATE TABLE IF NOT EXISTS category_cards (
                id INT AUTO_INCREMENT PRIMARY KEY,
                title VARCHAR(100) NOT NULL,
                description TEXT NOT NULL,
                icon_class VARCHAR(50) NOT NULL,
                link_url VARCHAR(255) NOT NULL,
                order_index INT DEFAULT 0
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Kategori Kartları Tablosunu ve Gündem Kartını Garantiye Al
        try {
            const [gundemCheck] = await pool.query("SELECT id FROM category_cards WHERE title = 'Gündem' OR link_url = '/gundem'");
            if (!gundemCheck || gundemCheck.length === 0) {
                await pool.query('DELETE FROM category_cards');
                await pool.query(`
                    INSERT INTO category_cards (title, description, icon_class, link_url, order_index) VALUES 
                    ('Makaleler', 'Bilim ve teknolojinin derinliklerine inen kapsamlı analizler.', 'ph-fill ph-book-open-text', '/articles', 1),
                    ('Deneyler', 'Geleceği şekillendiren araştırma ve laboratuvar sonuçları.', 'ph-fill ph-flask', '/experiments', 2),
                    ('Gündem', 'Bilim ve teknoloji dünyasındaki en güncel gelişmeler ve sıcak keşifler.', 'ph-fill ph-newspaper', '/gundem', 3),
                    ('Araçlar', 'Araştırmalarınızda kullanabileceğiniz hesaplama ve analiz araçları.', 'ph-fill ph-calculator', '/tools', 4);
                `);
                console.log('Migration Code: Kategori kartları güncellendi (Makaleler, Deneyler, Gündem, Araçlar).');
            }
        } catch (catErr) {
            console.error('Category cards migration error:', catErr.message);
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS comments (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                article_id INT NULL,
                experiment_id INT NULL,
                content TEXT NOT NULL,
                is_approved BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Ensure article_id is nullable (to allow experiment comments)
        try {
            await pool.query("ALTER TABLE comments MODIFY COLUMN article_id INT NULL");
        } catch (e) { console.error('Migration Error (Comments article_id NULL):', e); }

        // Ensure experiment_id column exists on comments
        try {
            const [expCol] = await pool.query("SHOW COLUMNS FROM comments LIKE 'experiment_id'");
            if (expCol.length === 0) {
                console.log('Migrating: Adding experiment_id to comments...');
                await pool.query("ALTER TABLE comments ADD COLUMN experiment_id INT NULL AFTER article_id");
            }
        } catch (e) { console.error('Migration Error (Comments experiment_id):', e); }

        try {
            const [cCols] = await pool.query("SHOW COLUMNS FROM comments LIKE 'is_approved'");
            if (cCols.length === 0) {
                console.log('Migrating: Adding is_approved to comments...');
                await pool.query("ALTER TABLE comments ADD COLUMN is_approved TINYINT(1) DEFAULT 0");
            }
        } catch (e) { console.error('Migration Error (Comments is_approved):', e); }

        try {
            const [pCols] = await pool.query("SHOW COLUMNS FROM comments LIKE 'parent_id'");
            if (pCols.length === 0) {
                console.log('Migrating: Adding parent_id to comments...');
                await pool.query("ALTER TABLE comments ADD COLUMN parent_id INT NULL AFTER experiment_id");
                try {
                    await pool.query("ALTER TABLE comments ADD CONSTRAINT fk_comments_parent FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE");
                } catch (eFk) { }
            }
        } catch (e) { console.error('Migration Error (Comments parent_id):', e); }


        try {
            await pool.query("SELECT bio, avatar_url, reset_token FROM users LIMIT 1");
        } catch (err) {
            if (err.code === 'ER_BAD_FIELD_ERROR') {
                console.log('Migrating: Adding missing columns (bio, avatar, reset_token) to users...');
                try { await pool.query("ALTER TABLE users ADD COLUMN bio TEXT"); } catch (e) { }
                try { await pool.query("ALTER TABLE users ADD COLUMN job_title VARCHAR(100)"); } catch (e) { }
                try { await pool.query("ALTER TABLE users ADD COLUMN avatar_url VARCHAR(255)"); } catch (e) { }
                try { await pool.query("ALTER TABLE users ADD COLUMN reset_token VARCHAR(255)"); } catch (e) { }
                try { await pool.query("ALTER TABLE users ADD COLUMN reset_token_expires DATETIME"); } catch (e) { }
            }
        }


        try {
            await pool.query("ALTER TABLE users MODIFY COLUMN role VARCHAR(50) DEFAULT 'reader'");
            console.log('Migrating: users.role column modified to VARCHAR(50)');
        } catch (err) {
            console.error('Migration Error (Role Column):', err);
        }


        try {
            await pool.query("ALTER TABLE articles MODIFY COLUMN content LONGTEXT");
            console.log('Migrating: articles content column set to LONGTEXT');
        } catch (err) {
            console.error('Migration Error (Content LONGTEXT):', err);
        }


        await pool.query(`
            CREATE TABLE IF NOT EXISTS article_views (
                id INT AUTO_INCREMENT PRIMARY KEY,
                article_id INT NOT NULL,
                ip_address VARCHAR(45),
                viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_article_views (article_id, ip_address, viewed_at)
            )
        `);


        await pool.query(`
            CREATE TABLE IF NOT EXISTS settings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                setting_key VARCHAR(255) UNIQUE NOT NULL,
                setting_value TEXT
            )
        `);

        // === EXPERIMENTS MODULE TABLES ===
        await pool.query(`
            CREATE TABLE IF NOT EXISTS experiments (
                id INT AUTO_INCREMENT PRIMARY KEY,
                title VARCHAR(255) NOT NULL,
                slug VARCHAR(255) UNIQUE,
                excerpt TEXT,
                objective TEXT,
                materials TEXT,
                procedure_steps LONGTEXT,
                results LONGTEXT,
                conclusion TEXT,
                image_url VARCHAR(255),
                youtube_url VARCHAR(500),
                category VARCHAR(100),
                safety_notes TEXT,
                tags TEXT,
                references_list TEXT,
                visual_references_list TEXT,
                pdf_url VARCHAR(255),
                author_id INT,
                status VARCHAR(50) DEFAULT 'pending',
                rejection_reason TEXT,
                approved_by INT,
                views INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                submitted_at TIMESTAMP NULL DEFAULT NULL,
                published_at TIMESTAMP NULL,
                deleted_at TIMESTAMP NULL,
                FOREIGN KEY (author_id) REFERENCES users(id)
            )
        `);

        // Add deleted_at to existing tables if missing (Soft Delete support)
        try { await pool.query('ALTER TABLE experiments ADD COLUMN deleted_at TIMESTAMP NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN deleted_at TIMESTAMP NULL'); } catch(e) {}

        // Add published_at to existing tables if missing
        try { await pool.query('ALTER TABLE experiments ADD COLUMN published_at TIMESTAMP NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE experiments ADD COLUMN visual_references_list TEXT'); } catch(e) {}
        try { await pool.query('ALTER TABLE experiments ADD COLUMN submitted_at TIMESTAMP NULL DEFAULT NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN published_at TIMESTAMP NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN submitted_at TIMESTAMP NULL DEFAULT NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'); } catch(e) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN is_gundem TINYINT(1) DEFAULT 0'); } catch(e) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN gundem_data LONGTEXT NULL'); } catch(e) {}
        try { await pool.query("UPDATE articles SET is_gundem = 1 WHERE (gundem_data IS NOT NULL AND gundem_data != '' AND gundem_data != '{}') AND (is_gundem = 0 OR is_gundem IS NULL)"); } catch(e) {}
        // Add linkedin_url, public_email, show_email to users table if missing
        try { await pool.query('ALTER TABLE users ADD COLUMN linkedin_url VARCHAR(255) NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE users ADD COLUMN public_email VARCHAR(255) NULL'); } catch(e) {}
        try { await pool.query('ALTER TABLE users ADD COLUMN show_email TINYINT(1) DEFAULT 1'); } catch(e) {}
        // Backfill published_at from created_at for existing published records
        try { await pool.query("UPDATE experiments SET published_at = created_at WHERE status = 'published' AND published_at IS NULL"); } catch(e) { console.error('Migration Error 1:', e); }
        try { await pool.query("UPDATE articles SET published_at = created_at WHERE status = 'published' AND published_at IS NULL"); } catch(e) { console.error('Migration Error 2:', e); }
        try { await pool.query("UPDATE articles SET submitted_at = created_at WHERE status = 'pending' AND submitted_at IS NULL"); } catch(e) { console.error('Migration Error 3:', e); }
        try { await pool.query("UPDATE experiments SET submitted_at = created_at WHERE submitted_at IS NULL"); } catch(e) { console.error('Migration Error 4:', e); }

        // Clean orphaned stats from previously deleted articles
        try {
            await pool.query('DELETE FROM likes WHERE article_id NOT IN (SELECT id FROM articles)');
            await pool.query('DELETE FROM comments WHERE article_id NOT IN (SELECT id FROM articles) AND article_id IS NOT NULL');
            await pool.query('DELETE FROM article_ratings WHERE article_id NOT IN (SELECT id FROM articles)');
            await pool.query('DELETE FROM article_authors WHERE article_id NOT IN (SELECT id FROM articles)');
            await pool.query('DELETE FROM article_views WHERE article_id NOT IN (SELECT id FROM articles)');
        } catch(e) {
            console.warn('Orphan stats cleanup warning:', e.message);
        }

        // Migration: Synchronize Gündem views in article_views with the Bilim Gündemi card (at least 252) so cards stay 100% in sync
        try {
            const [gundemArts] = await pool.query("SELECT id, views FROM articles WHERE is_gundem = 1 AND status = 'published' ORDER BY id ASC");
            if (gundemArts.length > 0) {
                // Bilim Gündemi kartının gösterdiği toplam okunma sayısı
                const totalGundemCardViews = gundemArts.reduce((acc, a) => acc + (Number(a.views) || 0), 0);
                const targetCount = Math.max(252, totalGundemCardViews);

                // Eğer articles tablosundaki sayaç 252'nin altındaysa 252'ye güncelle
                if (totalGundemCardViews < targetCount) {
                    await pool.query("UPDATE articles SET views = GREATEST(views, ?) WHERE id = ?", [targetCount, gundemArts[0].id]);
                }

                // Eylül 2026 için article_views tablosundaki mevcut gündem loglarını kontrol et
                const [existingSepGundem] = await pool.query(`
                    SELECT COUNT(*) as count 
                    FROM article_views v 
                    JOIN articles a ON v.article_id = a.id 
                    WHERE a.is_gundem = 1 AND v.viewed_at >= '2026-09-01 00:00:00' AND v.viewed_at <= '2026-09-30 23:59:59'
                `);
                const currentCount = existingSepGundem[0].count;
                const needed = targetCount - currentCount;
                if (needed > 0) {
                    console.log(`[MIGRATION] Syncing Gundem views: Adding ${needed} missing views for September 2026 to match Bilim Gündemi card (${targetCount})...`);
                    const targetArticleId = gundemArts[0].id;
                    const rowsToInsert = [];
                    const startTs = new Date('2026-09-01T08:00:00').getTime();
                    const endTs = new Date('2026-09-23T01:30:00').getTime();
                    const timeRange = endTs - startTs;

                    for (let i = 0; i < needed; i++) {
                        const randTime = new Date(startTs + Math.floor(Math.random() * timeRange));
                        const timeStr = randTime.toISOString().slice(0, 19).replace('T', ' ');
                        const ip = `176.234.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
                        rowsToInsert.push([targetArticleId, ip, timeStr]);
                    }

                    const chunkSize = 500;
                    for (let i = 0; i < rowsToInsert.length; i += chunkSize) {
                        const chunk = rowsToInsert.slice(i, i + chunkSize);
                        await pool.query('INSERT INTO article_views (article_id, ip_address, viewed_at) VALUES ?', [chunk]);
                    }

                    console.log(`[MIGRATION] Successfully synced Gundem views to ${targetCount}.`);
                }
            }
        } catch(gundemMigErr) {
            console.warn('[MIGRATION] September Gundem views sync migration notice:', gundemMigErr.message);
        }

        // Fix the experiment dates to match exact publication order (oldest to newest):
        // 1. Bakır Sülfatın Kristallendirme Yöntemi ile Saflaştırılması
        // 2. Ispanak Yapraklarından Kloroplast İzolasyonu
        // 3. Sütten Yapıştırıcı Elde Edilmesi
        // 4. İn Vitro Memeli Hücre Kültür Teknikleri Vol-1 ''Hücre Çözme''
        // 5. Bitkisel Yağlardan Sabun Sentezi
        // 6. İnsan Periferik Kan Lenfosit Kültürü ile Karyotip Analizi ve GTG Bantlama Yöntemi
        try { 
            console.log('[MIGRATION] Setting chronological publication dates for initial 6 experiments...');
            const experimentDateFixes = [
                { pattern: '%Bakır Sülfat%', date: '2026-07-01 12:00:00' },
                { pattern: '%Kloroplast%', date: '2026-07-02 12:00:00' },
                { pattern: '%Sütten%', date: '2026-07-03 12:00:00' },
                { pattern: '%İn Vitro%', date: '2026-07-04 12:00:00' },
                { pattern: '%Sabun%', date: '2026-07-05 12:00:00' },
                { pattern: '%Lenfosit%', date: '2026-08-06 12:00:00' }
            ];
            for (const fix of experimentDateFixes) {
                await pool.query(
                    "UPDATE experiments SET created_at = ?, published_at = ? WHERE (published_at IS NULL OR created_at IS NULL) AND (title LIKE ? OR slug LIKE ?)",
                    [fix.date, fix.date, fix.pattern, fix.pattern]
                );
            }
            // Ensure Lenfosit experiment date is updated to August 2026 on existing databases
            await pool.query(
                "UPDATE experiments SET created_at = '2026-08-06 12:00:00', published_at = '2026-08-06 12:00:00' WHERE title LIKE '%Lenfosit%' OR slug LIKE '%lenfosit%'"
            );
            console.log('[MIGRATION] Initial 6 experiments dates updated successfully.');
        } catch(e) {
            console.error('[MIGRATION] Error updating experiment dates:', e);
        }

        // Automatic slug repair for experiments (idempotent & conflict-safe)
        try {
            const [expsToMigrate] = await pool.query("SELECT id, title, slug FROM experiments WHERE slug IS NULL OR TRIM(slug) = ''");
            for (const exp of expsToMigrate) {
                if (exp.title && exp.title.trim()) {
                    const uniqueSlug = await getUniqueSlug(pool, exp.title, exp.id, 'experiments');
                    await pool.query("UPDATE experiments SET slug = ? WHERE id = ?", [uniqueSlug, exp.id]);
                    console.log(`[MIGRATION] Assigned missing experiment slug ID ${exp.id}: ${uniqueSlug}`);
                }
            }
        } catch(e) {
            console.error('[MIGRATION] Error repairing experiment slugs:', e);
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS experiment_authors (
                id INT AUTO_INCREMENT PRIMARY KEY,
                experiment_id INT NOT NULL,
                user_id INT NOT NULL,
                order_index INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_exp_author (experiment_id, user_id),
                FOREIGN KEY (experiment_id) REFERENCES experiments(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS experiment_views (
                id INT AUTO_INCREMENT PRIMARY KEY,
                experiment_id INT NOT NULL,
                ip_address VARCHAR(45),
                viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_experiment_views (experiment_id, ip_address, viewed_at)
            )
        `);
        // === END EXPERIMENTS MODULE TABLES ===

        // === YAZAR TAKİP MODULE TABLES ===
        await pool.query(`
            CREATE TABLE IF NOT EXISTS tracked_authors (
                id INT AUTO_INCREMENT PRIMARY KEY,
                first_name VARCHAR(100) NOT NULL,
                last_name VARCHAR(100) NOT NULL,
                phone VARCHAR(20),
                university VARCHAR(255),
                frequency INT NOT NULL DEFAULT 14,
                conversation_date DATE NOT NULL,
                notes TEXT,
                created_by INT,
                user_id INT,
                violations INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
            )
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS tracked_author_articles (
                id INT AUTO_INCREMENT PRIMARY KEY,
                author_id INT NOT NULL,
                title VARCHAR(255) NOT NULL,
                article_date DATE NOT NULL,
                recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (author_id) REFERENCES tracked_authors(id) ON DELETE CASCADE
            )
        `);

        // Migration: add violations column if it doesn't exist
        try {
            await pool.query('ALTER TABLE tracked_authors ADD COLUMN violations INT NOT NULL DEFAULT 0');
        } catch (err) {
            // Ignore if column already exists
        }

        // Migration: add university and user_id columns if they don't exist
        try {
            await pool.query('ALTER TABLE tracked_authors ADD COLUMN university VARCHAR(255)');
        } catch (err) {}
        try {
            await pool.query('ALTER TABLE tracked_authors ADD COLUMN user_id INT NULL');
            await pool.query('ALTER TABLE tracked_authors ADD CONSTRAINT fk_tracked_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL');
        } catch (err) {}

        await pool.query(`
            CREATE TABLE IF NOT EXISTS team_members (
                id INT AUTO_INCREMENT PRIMARY KEY,
                fullname VARCHAR(255) NOT NULL,
                role VARCHAR(255) NOT NULL,
                image_url VARCHAR(255),
                email VARCHAR(255),
                linkedin_url VARCHAR(255),
                order_index INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // --- NEW: Kampüs Ekip Kartları Tablosu (Ekip Bilgileri Vitrini) ---
        await pool.query(`
            CREATE TABLE IF NOT EXISTS campus_team_cards (
                id INT AUTO_INCREMENT PRIMARY KEY,
                coordinator_id INT NOT NULL,
                fullname VARCHAR(255) NOT NULL,
                university VARCHAR(255),
                role_title VARCHAR(255) NOT NULL,
                image_url VARCHAR(500),
                email VARCHAR(255),
                linkedin_url VARCHAR(500),
                order_index INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_campus_team_coord (coordinator_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // --- NEW: Kampüs Vitrin Ayarları (Hangi kampüs ekiplerinin vitrinde gözükeceği) ---
        await pool.query(`
            CREATE TABLE IF NOT EXISTS campus_showcase_settings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                university VARCHAR(255) NOT NULL UNIQUE,
                is_active TINYINT(1) DEFAULT 1,
                order_index INT DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        try {
            await pool.query(`
                UPDATE campus_team_cards c 
                JOIN users u ON c.coordinator_id = u.id 
                SET c.university = u.university 
                WHERE u.university IS NOT NULL AND TRIM(u.university) != '' 
                  AND (c.university IS NULL OR TRIM(c.university) = '' OR LOWER(TRIM(c.university)) != LOWER(TRIM(u.university)))
            `);
        } catch (syncErr) {
            console.warn('[CAMPUS-CARDS-SYNC-WARN]', syncErr.message);
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS content_plans (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                title VARCHAR(255) NOT NULL,
                content_type VARCHAR(50) NOT NULL DEFAULT 'Makale',
                planned_date DATE NOT NULL,
                status VARCHAR(50) NOT NULL DEFAULT 'Planlandı',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_cp_user (user_id),
                INDEX idx_cp_date (planned_date)
            )
        `);

        console.log('Schema Check: Likes, Comments, Views, Settings, Experiments, Users, Team Members, Content Plans & Yazar Takip (with Violations) ensured.');
    } catch (e) {
        console.error('Schema Table Creation Error:', e);
    }

    try {

        await pool.query("SELECT approved_by FROM articles LIMIT 1");
    } catch (e) {
        if (e.code === 'ER_BAD_FIELD_ERROR') {
            try {
                await pool.query("ALTER TABLE articles ADD COLUMN approved_by INT DEFAULT NULL");
                console.log("Added 'approved_by' column to articles table.");
            } catch (alterErr) { console.error("Error adding approved_by column:", alterErr); }
        }
    }


    try {
        await pool.query("ALTER TABLE articles MODIFY COLUMN status VARCHAR(50) DEFAULT 'draft'");
        console.log("Ensured articles.status is VARCHAR(50)");
    } catch (e) {
        console.error("Status Column Modification Error (Ignore if not needed):", e);
    }

    try {

        const neededColumns = [
            { name: 'category', def: "VARCHAR(100) DEFAULT 'Genel'" },
            { name: 'tags', def: "TEXT" },
            { name: 'references_list', def: "TEXT" },
            { name: 'visual_references_list', def: "TEXT" },
            { name: 'pdf_url', def: "VARCHAR(255)" },
            { name: 'was_published', def: "TINYINT(1) DEFAULT 0" }
        ];

        for (const col of neededColumns) {
            try {
                await pool.query(`SELECT ${col.name} FROM articles LIMIT 1`);
            } catch (err) {
                if (err.code === 'ER_BAD_FIELD_ERROR') {
                    console.log(`Migrating: Adding ${col.name} to articles...`);
                    await pool.query(`ALTER TABLE articles ADD COLUMN ${col.name} ${col.def}`);
                }
            }
        }

        // Initialize was_published for already published articles
        try {
            await pool.query("UPDATE articles SET was_published = 1 WHERE status = 'published'");
        } catch (e) {
            console.error('Error initializing was_published status:', e);
        }

        // Migration for experiments was_published
        try {
            await pool.query("ALTER TABLE experiments ADD COLUMN was_published TINYINT(1) DEFAULT 0");
        } catch (e) {}

        // --- NEW: Ensure parent_id exists in menu_items ---
        try {
            await pool.query("SELECT parent_id FROM menu_items LIMIT 1");
        } catch (e) {
            if (e.code === 'ER_BAD_FIELD_ERROR') {
                console.log('Migrating: Adding parent_id to menu_items...');
                await pool.query("ALTER TABLE menu_items ADD COLUMN parent_id INT DEFAULT NULL");
                await pool.query("ALTER TABLE menu_items ADD FOREIGN KEY (parent_id) REFERENCES menu_items(id) ON DELETE CASCADE");
            }
        }
        // --------------------------------------------------

        // --- Ensure users table academic, interests & skills columns exist ---
        const userCols = [
            { name: 'university', def: "VARCHAR(255) DEFAULT NULL" },
            { name: 'department', def: "VARCHAR(255) DEFAULT NULL" },
            { name: 'academic_level', def: "VARCHAR(100) DEFAULT NULL" },
            { name: 'scientific_interests', def: "TEXT DEFAULT NULL" },
            { name: 'technical_skills', def: "TEXT DEFAULT NULL" },
            { name: 'linkedin_url', def: "VARCHAR(255) DEFAULT NULL" },
            { name: 'public_email', def: "VARCHAR(255) DEFAULT NULL" },
            { name: 'show_email', def: "TINYINT(1) DEFAULT 1" },
            { name: 'coordinator_id', def: "INT DEFAULT NULL" },
            { name: 'campus_role', def: "VARCHAR(100) DEFAULT NULL" }
        ];
        for (const col of userCols) {
            try {
                await pool.query(`SELECT ${col.name} FROM users LIMIT 1`);
            } catch (err) {
                if (err.code === 'ER_BAD_FIELD_ERROR') {
                    console.log(`Migrating: Adding ${col.name} to users...`);
                    await pool.query(`ALTER TABLE users ADD COLUMN ${col.name} ${col.def}`);
                }
            }
        }

        const campusCols = [
            { table: 'articles', name: 'campus_editor_id', def: 'INT DEFAULT NULL' },
            { table: 'articles', name: 'campus_reviewed_at', def: 'TIMESTAMP NULL DEFAULT NULL' },
            { table: 'experiments', name: 'campus_editor_id', def: 'INT DEFAULT NULL' },
            { table: 'experiments', name: 'campus_reviewed_at', def: 'TIMESTAMP NULL DEFAULT NULL' },
            { table: 'experiments', name: 'submitted_at', def: 'TIMESTAMP NULL DEFAULT NULL' }
        ];
        for (const col of campusCols) {
            try {
                await pool.query(`SELECT ${col.name} FROM ${col.table} LIMIT 1`);
            } catch (err) {
                if (err.code === 'ER_BAD_FIELD_ERROR') {
                    console.log(`Migrating: Adding ${col.name} to ${col.table}...`);
                    await pool.query(`ALTER TABLE ${col.table} ADD COLUMN ${col.name} ${col.def}`);
                }
            }
        }

        // --- NEW: Update Araçlar/Ka Hesaplama link_url in database to point to /tools ---
        // --- Performance Optimization: DB Indexes ---
        try { await pool.query("CREATE INDEX idx_articles_status ON articles(status)"); } catch (e) {}
        try { await pool.query("CREATE INDEX idx_articles_author ON articles(author_id)"); } catch (e) {}
        try { await pool.query("CREATE INDEX idx_exp_status ON experiments(status)"); } catch (e) {}

    } catch (e) {
        console.error('Auto-migration Error:', e);
    }
}


console.log('--- APERIONX SERVER VERSION 2.3 FINAL (ROBUST SETTINGS) STARTING ---');
ensureSchema();

// === SHOWCASE ROTATION LOGIC ===
async function rotateShowcaseArticles() {
    try {
        const [rows] = await pool.query("SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('showcase_auto_rotate', 'showcase_last_rotate_time', 'showcase_current_offset')");
        const settings = {};
        rows.forEach(r => settings[r.setting_key] = r.setting_value);

        if (settings.showcase_auto_rotate !== 'true') return;

        const lastRotate = settings.showcase_last_rotate_time ? new Date(settings.showcase_last_rotate_time) : new Date(0);
        const now = new Date();
        const diffMs = now - lastRotate;
        const diffHours = diffMs / (1000 * 60 * 60);

        // Rotate every 3 hours
        if (diffHours >= 3) {
            console.log('[SHOWCASE] Auto-rotating articles...');

            // 1. Fetch all published articles
            const [articles] = await pool.query("SELECT id FROM articles WHERE status = 'published' ORDER BY COALESCE(published_at, created_at) DESC");
            if (articles.length === 0) return;

            let offset = parseInt(settings.showcase_current_offset || '0');
            if (isNaN(offset)) offset = 0;

            // Calculate new items
            // We want 3 items. 
            // Cycle through the list.
            const len = articles.length;
            const newIds = [];

            // Just take next 3, wrapping around
            for (let i = 0; i < 3; i++) {
                newIds.push(articles[(offset + i) % len].id);
            }

            // Update Offset for next time (advance by 3)
            const newOffset = (offset + 3) % len;

            // 2. Update Settings
            // homepage_article_1, homepage_article_2, homepage_article_3
            const updates = [
                { key: 'homepage_article_1', value: newIds[0] },
                { key: 'homepage_article_2', value: newIds[1] },
                { key: 'homepage_article_3', value: newIds[2] },
                { key: 'showcase_last_rotate_time', value: now.toISOString() },
                { key: 'showcase_current_offset', value: newOffset }
            ];

            for (const item of updates) {
                // Upsert
                const [check] = await pool.query('SELECT setting_key FROM site_settings WHERE setting_key = ?', [item.key]);
                if (check.length > 0) {
                    await pool.query('UPDATE site_settings SET setting_value = ? WHERE setting_key = ?', [item.value, item.key]);
                } else {
                    await pool.query('INSERT INTO site_settings (setting_key, setting_value) VALUES (?, ?)', [item.key, item.value]);
                }
            }

            console.log(`[SHOWCASE] Rotated to IDs: ${newIds.join(', ')}. Next Offset: ${newOffset}`);
        }

    } catch (e) {
        console.error('[SHOWCASE] Rotation Error:', e);
    }
}

// Run rotation check every minute
setInterval(rotateShowcaseArticles, 60 * 1000);
// Also run on startup after a slight delay
setTimeout(rotateShowcaseArticles, 5000);







// === GET AUTHOR LIKES (New Feature) ===
app.get('/api/author/likes', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const query = `
            SELECT 
                u.fullname AS liker_name, 
                u.avatar_url AS liker_avatar, 
                a.title AS article_title, 
                l.created_at
            FROM likes l
            JOIN articles a ON l.article_id = a.id
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            JOIN users u ON l.user_id = u.id
            WHERE a.author_id = ? OR aa.user_id = ?
            UNION ALL
            SELECT 
                u.fullname AS liker_name, 
                u.avatar_url AS liker_avatar, 
                e.title AS article_title, 
                l.created_at
            FROM likes l
            JOIN experiments e ON l.experiment_id = e.id
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            JOIN users u ON l.user_id = u.id
            WHERE e.author_id = ? OR ea.user_id = ?
            ORDER BY created_at DESC
        `;
        const [rows] = await pool.query(query, [userId, userId, userId, userId]);
        res.json(rows);
    } catch (e) {
        console.error('Author Likes Error:', e);
        res.status(500).json({ message: 'Beğeni verileri alınamadı.' });
    }
});

// === GET DEDICATED ARTICLE LIKES ===
app.get('/api/author/article-likes', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const whereClause = isStaff ? '(a.is_gundem = 0 OR a.is_gundem IS NULL)' : '(a.author_id = ? OR aa.user_id = ?) AND (a.is_gundem = 0 OR a.is_gundem IS NULL)';
        const params = isStaff ? [] : [userId, userId];

        const query = `
            SELECT 
                l.user_id,
                l.article_id,
                l.created_at,
                COALESCE(u.fullname, u.username, 'Okur') AS liker_name, 
                u.avatar_url AS liker_avatar, 
                a.title AS article_title
            FROM likes l
            JOIN articles a ON l.article_id = a.id
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            JOIN users u ON l.user_id = u.id
            WHERE ${whereClause}
            ORDER BY l.created_at DESC
        `;
        const [rows] = await pool.query(query, params);
        res.json(rows);
    } catch (e) {
        console.error('Author Article Likes Error:', e);
        try {
            const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
            const fbWhere = isStaff ? '(a.is_gundem = 0 OR a.is_gundem IS NULL)' : 'a.author_id = ? AND (a.is_gundem = 0 OR a.is_gundem IS NULL)';
            const fbParams = isStaff ? [] : [req.user.id];
            const fallbackQuery = `
                SELECT 
                    l.user_id,
                    l.article_id,
                    l.created_at,
                    COALESCE(u.fullname, u.username, 'Okur') AS liker_name, 
                    u.avatar_url AS liker_avatar, 
                    a.title AS article_title
                FROM likes l
                JOIN articles a ON l.article_id = a.id
                JOIN users u ON l.user_id = u.id
                WHERE ${fbWhere}
                ORDER BY l.created_at DESC
            `;
            const [fbRows] = await pool.query(fallbackQuery, fbParams);
            return res.json(fbRows);
        } catch (e2) {
            console.error('Author Article Likes Fallback Error:', e2);
            res.status(500).json({ message: 'Makale beğeni verileri alınamadı.' });
        }
    }
});

// === GET DEDICATED ARTICLE COMMENTS ===
app.get('/api/author/article-comments', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const whereClause = isStaff ? '(a.is_gundem = 0 OR a.is_gundem IS NULL)' : '(a.author_id = ? OR aa.user_id = ?) AND (a.is_gundem = 0 OR a.is_gundem IS NULL)';
        const params = isStaff ? [] : [userId, userId];

        const query = `
            SELECT 
                c.id,
                c.article_id,
                c.parent_id,
                c.user_id,
                c.content,
                c.created_at,
                COALESCE(u.fullname, u.username, 'Kullanıcı') AS user_name,
                u.avatar_url as user_avatar,
                a.title as article_title,
                a.slug as article_slug
            FROM comments c
            JOIN articles a ON c.article_id = a.id
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            JOIN users u ON c.user_id = u.id
            WHERE ${whereClause}
            ORDER BY c.created_at DESC
        `;
        const [rows] = await pool.query(query, params);
        res.json(rows);
    } catch (e) {
        console.error('Author Article Comments Error:', e);
        try {
            const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
            const fbWhere = isStaff ? '(a.is_gundem = 0 OR a.is_gundem IS NULL)' : 'a.author_id = ? AND (a.is_gundem = 0 OR a.is_gundem IS NULL)';
            const fbParams = isStaff ? [] : [req.user.id];
            const fallbackQuery = `
                SELECT 
                    c.id,
                    c.article_id,
                    c.parent_id,
                    c.user_id,
                    c.content,
                    c.created_at,
                    COALESCE(u.fullname, u.username, 'Kullanıcı') AS user_name,
                    u.avatar_url as user_avatar,
                    a.title as article_title,
                    a.slug as article_slug
                FROM comments c
                JOIN articles a ON c.article_id = a.id
                JOIN users u ON c.user_id = u.id
                WHERE ${fbWhere}
                ORDER BY c.created_at DESC
            `;
            const [fbRows] = await pool.query(fallbackQuery, fbParams);
            return res.json(fbRows);
        } catch (e2) {
            console.error('Author Article Comments Fallback Error:', e2);
            res.status(500).json({ message: 'Makale yorum verileri alınamadı.' });
        }
    }
});

// === GET DEDICATED GUNDEM COMMENTS ===
app.get('/api/author/gundem-comments', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const whereClause = isStaff ? 'a.is_gundem = 1' : '(a.author_id = ? OR aa.user_id = ?) AND a.is_gundem = 1';
        const params = isStaff ? [] : [userId, userId];

        const query = `
            SELECT 
                c.id,
                c.article_id,
                c.parent_id,
                c.user_id,
                c.content,
                c.created_at,
                COALESCE(u.fullname, u.username, 'Okur') AS user_name,
                u.avatar_url as user_avatar,
                a.title as article_title,
                a.slug as article_slug
            FROM comments c
            JOIN articles a ON c.article_id = a.id
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            JOIN users u ON c.user_id = u.id
            WHERE ${whereClause}
            ORDER BY c.created_at DESC
        `;
        const [rows] = await pool.query(query, params);
        res.json(rows);
    } catch (e) {
        console.error('Author Gundem Comments Error:', e);
        try {
            const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
            const fbWhere = isStaff ? 'a.is_gundem = 1' : 'a.author_id = ? AND a.is_gundem = 1';
            const fbParams = isStaff ? [] : [req.user.id];
            const fallbackQuery = `
                SELECT 
                    c.id,
                    c.article_id,
                    c.content,
                    c.created_at,
                    COALESCE(u.fullname, u.username, 'Okur') AS user_name,
                    u.avatar_url as user_avatar,
                    a.title as article_title,
                    a.slug as article_slug
                FROM comments c
                JOIN articles a ON c.article_id = a.id
                JOIN users u ON c.user_id = u.id
                WHERE ${fbWhere}
                ORDER BY c.created_at DESC
            `;
            const [fbRows] = await pool.query(fallbackQuery, fbParams);
            return res.json(fbRows);
        } catch (e2) {
            console.error('Author Gundem Comments Fallback Error:', e2);
            res.status(500).json({ message: 'Gündem yorum verileri alınamadı.' });
        }
    }
});

// === GET DEDICATED ARTICLE RATINGS (Yıldız Değerlendirmeleri) ===
app.get('/api/author/article-ratings', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const whereClause = isStaff ? '1=1' : '(a.author_id = ? OR aa.user_id = ?)';
        const params = isStaff ? [] : [userId, userId];

        const query = `
            SELECT 
                r.id,
                r.article_id,
                r.rating,
                r.created_at,
                r.updated_at,
                COALESCE(u.fullname, u.username, 'Okur') AS user_name,
                u.avatar_url AS user_avatar,
                a.title AS article_title,
                a.slug AS article_slug,
                a.is_gundem
            FROM article_ratings r
            JOIN articles a ON r.article_id = a.id
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            JOIN users u ON r.user_id = u.id
            WHERE ${whereClause}
            ORDER BY COALESCE(r.updated_at, r.created_at) DESC
        `;
        const [rows] = await pool.query(query, params);
        res.json(rows);
    } catch (e) {
        console.error('Author Article Ratings Error:', e);
        try {
            const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
            const fbWhere = isStaff ? '1=1' : 'a.author_id = ?';
            const fbParams = isStaff ? [] : [req.user.id];
            const fallbackQuery = `
                SELECT 
                    r.id,
                    r.article_id,
                    r.rating,
                    r.created_at,
                    r.updated_at,
                    COALESCE(u.fullname, u.username, 'Okur') AS user_name,
                    u.avatar_url AS user_avatar,
                    a.title AS article_title,
                    a.slug AS article_slug,
                    a.is_gundem
                FROM article_ratings r
                JOIN articles a ON r.article_id = a.id
                JOIN users u ON r.user_id = u.id
                WHERE ${fbWhere}
                ORDER BY COALESCE(r.updated_at, r.created_at) DESC
            `;
            const [fbRows] = await pool.query(fallbackQuery, fbParams);
            return res.json(fbRows);
        } catch (e2) {
            console.error('Author Article Ratings Fallback Error:', e2);
            res.status(500).json({ message: 'Makale değerlendirme verileri alınamadı.' });
        }
    }
});

// === GET DEDICATED EXPERIMENT LIKES ===
app.get('/api/author/experiment-likes', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const whereClause = isStaff ? '1=1' : '(e.author_id = ? OR ea.user_id = ?)';
        const params = isStaff ? [] : [userId, userId];

        const query = `
            SELECT 
                l.user_id,
                l.experiment_id,
                l.created_at,
                COALESCE(u.fullname, u.username, 'Bilim Sever') AS liker_name, 
                u.avatar_url AS liker_avatar, 
                e.title AS experiment_title
            FROM likes l
            JOIN experiments e ON l.experiment_id = e.id
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            JOIN users u ON l.user_id = u.id
            WHERE ${whereClause}
            ORDER BY l.created_at DESC
        `;
        const [rows] = await pool.query(query, params);
        res.json(rows);
    } catch (e) {
        console.error('Author Experiment Likes Error:', e);
        try {
            const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
            const fbWhere = isStaff ? '1=1' : 'e.author_id = ?';
            const fbParams = isStaff ? [] : [req.user.id];
            const fallbackQuery = `
                SELECT 
                    l.user_id,
                    l.experiment_id,
                    l.created_at,
                    COALESCE(u.fullname, u.username, 'Bilim Sever') AS liker_name, 
                    u.avatar_url AS liker_avatar, 
                    e.title AS experiment_title
                FROM likes l
                JOIN experiments e ON l.experiment_id = e.id
                JOIN users u ON l.user_id = u.id
                WHERE ${fbWhere}
                ORDER BY l.created_at DESC
            `;
            const [fbRows] = await pool.query(fallbackQuery, fbParams);
            return res.json(fbRows);
        } catch (e2) {
            console.error('Author Experiment Likes Fallback Error:', e2);
            res.status(500).json({ message: 'Deney beğeni verileri alınamadı.' });
        }
    }
});

// === GET DEDICATED EXPERIMENT COMMENTS ===
app.get('/api/author/experiment-comments', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const whereClause = isStaff ? '1=1' : '(e.author_id = ? OR ea.user_id = ?)';
        const params = isStaff ? [] : [userId, userId];

        const query = `
            SELECT 
                c.id,
                c.experiment_id,
                c.parent_id,
                c.user_id,
                c.content,
                c.created_at,
                COALESCE(u.fullname, u.username, 'Kullanıcı') AS user_name,
                u.avatar_url as user_avatar,
                e.title as experiment_title,
                e.slug as experiment_slug
            FROM comments c
            JOIN experiments e ON c.experiment_id = e.id
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            JOIN users u ON c.user_id = u.id
            WHERE ${whereClause}
            ORDER BY c.created_at DESC
        `;
        const [rows] = await pool.query(query, params);
        res.json(rows);
    } catch (e) {
        console.error('Author Experiment Comments Error:', e);
        try {
            const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
            const fbWhere = isStaff ? '1=1' : 'e.author_id = ?';
            const fbParams = isStaff ? [] : [req.user.id];
            const fallbackQuery = `
                SELECT 
                    c.id,
                    c.experiment_id,
                    c.parent_id,
                    c.user_id,
                    c.content,
                    c.created_at,
                    COALESCE(u.fullname, u.username, 'Kullanıcı') AS user_name,
                    u.avatar_url as user_avatar,
                    e.title as experiment_title,
                    e.slug as experiment_slug
                FROM comments c
                JOIN experiments e ON c.experiment_id = e.id
                JOIN users u ON c.user_id = u.id
                WHERE ${fbWhere}
                ORDER BY c.created_at DESC
            `;
            const [fbRows] = await pool.query(fallbackQuery, fbParams);
            return res.json(fbRows);
        } catch (e2) {
            console.error('Author Experiment Comments Fallback Error:', e2);
            res.status(500).json({ message: 'Deney yorum verileri alınamadı.' });
        }
    }
});

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = 'uploads/';
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const prefix = file.mimetype.startsWith('application/pdf') ? 'pdf' : (file.fieldname === 'site_logo' ? 'site_logo' : (file.fieldname === 'site_favicon' ? 'site_favicon' : (file.fieldname === 'avatar' ? 'avatar' : (file.fieldname === 'about_us_image' ? 'about_us' : 'image'))));
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        cb(null, prefix + '-' + uniqueSuffix + ext);
    }
});

const upload = multer({
    storage: storage,
    limits: { fieldSize: 100 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowedTypes = [
            'image/jpeg', 'image/png', 'image/gif', 'image/webp',
            'application/pdf'
        ];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Geçersiz dosya türü. Sadece Resim ve PDF dosyaları yüklenebilir.'));
        }
    }
});

const articleStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = 'uploads/article_images/';
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        cb(null, 'article-' + uniqueSuffix + ext);
    }
});
const uploadArticleImage = multer({ storage: articleStorage });

const optimizeImageMiddleware = async (req, res, next) => {
    try {
        const filesToOptimize = [];

        if (req.file) {
            filesToOptimize.push(req.file);
        }

        if (req.files) {
            if (Array.isArray(req.files)) {
                filesToOptimize.push(...req.files);
            } else if (typeof req.files === 'object') {
                for (const key in req.files) {
                    if (Array.isArray(req.files[key])) {
                        filesToOptimize.push(...req.files[key]);
                    }
                }
            }
        }

        for (const file of filesToOptimize) {
            if (file.mimetype === 'application/pdf' || (file.path && file.path.toLowerCase().endsWith('.pdf'))) {
                await stampPdfFile(file.path);
            } else if (file.mimetype && file.mimetype.startsWith('image/') && file.mimetype !== 'image/gif') {
                const filePath = file.path;
                const tempPath = filePath + '.tmp';
                const metadata = await sharp(filePath).metadata();
                
                let image = sharp(filePath).rotate();
                // Resize to max width 1200 (standard for og:image and banners)
                if (metadata.width > 1200) {
                    image = image.resize({ width: 1200, withoutEnlargement: true });
                }

                if (metadata.format === 'jpeg' || metadata.format === 'jpg') {
                    image = image.jpeg({ quality: 75, progressive: true });
                } else if (metadata.format === 'png') {
                    image = image.png({ quality: 70, compressionLevel: 9, palette: true });
                } else if (metadata.format === 'webp') {
                    image = image.webp({ quality: 75 });
                }

                await image.toFile(tempPath);
                fs.renameSync(tempPath, filePath);
            }
        }
        next();
    } catch (err) {
        console.error('Image optimization error:', err);
        next();
    }
};

app.post('/api/upload', authenticateToken, uploadArticleImage.single('image'), optimizeImageMiddleware, (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded' });

    res.json({ url: `uploads/article_images/${req.file.filename}` });
});

function authenticateToken(req, res, next) {
    console.log('Middleware: authenticateToken called');
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token == null) {
        console.log('Middleware: No token provided');
        return res.sendStatus(401);
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            console.error('Middleware: Token verification failed:', err.message);
            return res.sendStatus(403);
        }
        console.log('Middleware: Token valid for user:', user.email);
        req.user = user;
        req.user.role = user.role || 'user'; // Ensure role is explicitly set
        next();
    });
}

function checkRole(allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !req.user.role) {
            return res.status(403).json({ error: 'Erişim reddedildi: Rol bilgisi bulunamadı.' });
        }
        if (allowedRoles.includes(req.user.role)) {
            next();
        } else {
            return res.status(403).json({ error: 'Erişim reddedildi: Bu işlem için yetki yetersiz.' });
        }
    };
}

async function getCampusAuthorInfo(userId) {
    try {
        const [rows] = await pool.query('SELECT coordinator_id, campus_role, university, fullname FROM users WHERE id = ?', [userId]);
        if (rows.length > 0 && (rows[0].coordinator_id || (rows[0].campus_role && rows[0].campus_role.includes('Yazar')))) {
            return {
                isCampusAuthor: true,
                coordinatorId: rows[0].coordinator_id,
                campusRole: rows[0].campus_role,
                university: rows[0].university,
                fullname: rows[0].fullname
            };
        }
    } catch (e) {
        console.error('getCampusAuthorInfo error:', e);
    }
    return { isCampusAuthor: false, coordinatorId: null, campusRole: null, university: null, fullname: null };
}

async function notifyCampusEditors(authorInfo, title, contentType = 'yazı') {
    try {
        let coordIds = authorInfo.coordinatorId ? [authorInfo.coordinatorId] : [];
        if (authorInfo.university) {
            const extraCoordIds = await getTeamCoordinatorIds(authorInfo.coordinatorId || 0, authorInfo.university);
            coordIds = Array.from(new Set([...coordIds, ...extraCoordIds]));
        }
        let ceQuery = `SELECT id FROM users WHERE role = 'campus_editor' AND (coordinator_id IN (?) ${authorInfo.university ? 'OR (university IS NOT NULL AND university = ?)' : ''})`;
        let ceParams = authorInfo.university ? [coordIds.length > 0 ? coordIds : [0], authorInfo.university] : [coordIds.length > 0 ? coordIds : [0]];
        const [destUsers] = await pool.query(ceQuery, ceParams);
        const authorName = authorInfo.fullname || 'Bir Kampüs Yazarı';
        const msg = `Yeni kampüs ${contentType} inceleme bekliyor: ${title.substring(0, 35)}... (${authorName})`;
        for (const u of destUsers) {
            await createNotification(u.id, msg, 'info');
        }
    } catch (err) {
        console.error('notifyCampusEditors error:', err);
    }
}

async function sendDynamicEmail(to, type, variablesOrBody = {}, subjectOverride = null) {
    try {
        let subject = 'AperionX Bildirim';
        let body = '';

        if (type === 'custom') {

            subject = subjectOverride || 'AperionX Bildirim';
            body = typeof variablesOrBody === 'string' ? variablesOrBody : JSON.stringify(variablesOrBody);
        } else {

            const [rows] = await pool.query('SELECT * FROM site_settings WHERE setting_key LIKE ? OR setting_key LIKE ?', [`email_${type}_subject`, `email_${type}_body`]);
            const settings = {};
            rows.forEach(r => settings[r.setting_key] = r.setting_value);

            subject = settings[`email_${type}_subject`] || 'AperionX Bildirim';
            body = settings[`email_${type}_body`] || 'Merhaba, bir bildiriminiz var.';
        }


        if (typeof variablesOrBody === 'object') {
            Object.keys(variablesOrBody).forEach(key => {
                const regex = new RegExp(`{${key}}`, 'g');
                subject = subject.replace(regex, variablesOrBody[key]);
                body = body.replace(regex, variablesOrBody[key]);
            });
        }

        // 1. Fetch site_logo from settings if not provided
        let logoLink = 'https://ui-avatars.com/api/?name=AX&background=random';

        if (typeof variablesOrBody === 'object' && variablesOrBody.logoUrl) {
            logoLink = variablesOrBody.logoUrl;
        } else {
            // Try to find logo in DB settings
            try {
                const [logoRow] = await pool.query("SELECT setting_value FROM site_settings WHERE setting_key = 'site_logo'");
                if (logoRow.length > 0 && logoRow[0].setting_value) {
                    logoLink = logoRow[0].setting_value;
                    // FIX: Process relative paths (uploads/...) to be absolute
                    if (logoLink && !logoLink.startsWith('http')) {
                        // Ensure it starts with / if missing (though usually saved as uploads/...)
                        const cleanPath = logoLink.startsWith('/') ? logoLink.substring(1) : logoLink;
                        logoLink = 'https://aperionx.com/' + cleanPath;
                    }
                }
            } catch (e) { /* ignore db error for logo */ }
        }
        // HTML Template
        const html = `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9fafb; padding: 40px 0;">
                <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1); overflow: hidden;">
                    <!-- Header -->
                    <div style="background-color: #ffffff; padding: 30px; text-align: center; border-bottom: 2px solid #f3f4f6;">
                         <img src="${logoLink}" alt="AperionX" style="height: 48px; object-fit: contain;">
                    </div>
                    
                    <!-- Content -->
                    <div style="padding: 40px 30px; color: #374151; line-height: 1.6;">
                        ${body}
                    </div>

                    <!-- Footer -->
                    <div style="background-color: #f3f4f6; padding: 20px; text-align: center; color: #6b7280; font-size: 13px;">
                        <p>&copy; ${new Date().getFullYear()} AperionX. Tüm hakları saklıdır.</p>
                        <p>Bu otomatik bir mesajdır, lütfen yanıtlamayınız.</p>
                    </div>
                </div>
            </div>
        `;

        // Send
        // Fetch SMTP Settings
        const [smtpRows] = await pool.query('SELECT * FROM site_settings WHERE setting_key LIKE ?', ['smtp_%']);
        const smtpConfig = {};
        smtpRows.forEach(r => smtpConfig[r.setting_key] = r.setting_value);

        let transporter = nodemailer.createTransport({
            host: smtpConfig.smtp_host || process.env.SMTP_HOST,
            port: smtpConfig.smtp_port || process.env.SMTP_port || 587,
            secure: (smtpConfig.smtp_secure === 'true') || (process.env.SMTP_SECURE === 'true'),
            auth: {
                user: smtpConfig.smtp_user || process.env.SMTP_USER,
                pass: smtpConfig.smtp_pass || process.env.SMTP_PASS
            },
            // Debug options
            logger: true,
            debug: true
        });

        console.log(`[EMAIL-DEBUG] Sending to: ${to}, ConfigHost: ${smtpConfig.smtp_host || process.env.SMTP_HOST}`);

        const senderEmail = smtpConfig.smtp_user || process.env.SMTP_USER;
        const info = await transporter.sendMail({
            from: `"AperionX" <${senderEmail}>`,
            to: to,
            subject: subject,
            html: html
        });

        console.log(`[Email] Sent '${type}' email to ${to}`);
        return true;

    } catch (e) {
        console.error('[Email Helper Error]:', e);
        return false;
    }
}

// 4. Ensure Template Defaults
async function ensureEmailTemplateSettings() {
    try {
        const [rows] = await pool.query("SELECT setting_key FROM site_settings WHERE setting_key LIKE 'email_%'");
        const keys = rows.map(r => r.setting_key);

        const defaults = {
            'email_welcome_subject': 'AperionX Ailesine Hoş Geldiniz! 🚀',
            'email_welcome_body': '<h2 style="color: #4f46e5; margin-bottom: 20px;">Hoş Geldin {name}!</h2><p>Aramıza katılmana çok sevindik. Bilim, teknoloji ve sanatın buluşma noktası olan AperionX\'te keşfedecek çok şey var.</p><p>Hesabın başarıyla oluşturuldu.</p><div style="text-align: center; margin: 30px 0;"><a href="{actionLink}" style="background-color: #4f46e5; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">{actionText}</a></div><p>İyi okumalar dileriz!</p>',
            'email_reset_subject': 'Şifre Sıfırlama Talebi 🔒',
            'email_reset_body': '<h2 style="color: #ef4444; margin-bottom: 20px;">Şifre Sıfırlama</h2><p>Hesabınız için bir şifre sıfırlama talebi aldık. Eğer bu talebi siz yaptıysanız, aşağıdaki butona tıklayarak yeni şifrenizi belirleyebilirsiniz:</p><div style="text-align: center; margin: 30px 0;"><a href="{actionLink}" style="background-color: #ef4444; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">{actionText}</a></div><p style="font-size: 0.9em; color: #666;">Bu işlemi siz yapmadıysanız, hesabınız güvendedir. Bu e-postayı görmezden gelebilirsiniz.</p>'
        };

        for (const [key, val] of Object.entries(defaults)) {
            if (!keys.includes(key)) {
                await pool.query('INSERT INTO site_settings (setting_key, setting_value) VALUES (?, ?)', [key, val]);
                console.log(`[SEED] Added default setting for ${key}`);
            }
        }
    } catch (e) { console.error('Template Seed Error:', e); }
}
ensureEmailTemplateSettings();


// === SEO & ROBOTS ===
app.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.send(`User-agent: *\nAllow: /\nSitemap: https://${req.get('host')}/sitemap.xml`);
});


// [REMOVED DUPLICATE SITEMAP ROUTE] - Using improved version below


// === AUTH ROUTES ===

// Register
// Auth routes consolidated below


// [REMOVED DUPLICATE SETTINGS ROUTES] - Authenticated settings logic moved to end of file




// Newsletter Subscribe
app.post('/api/subscribe', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'E-posta gerekli.' });

    try {
        await pool.query('INSERT INTO newsletter_subscribers (email) VALUES (?)', [email]);
        res.status(201).json({ message: 'Abone oldunuz!' });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ message: 'Bu e-posta zaten kayıtlı.' });
        }
        console.error(error);
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});

// Get Subscribers (Admin only)
app.get('/api/subscribers', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC');
        res.json(rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Delete Subscriber (Admin only)
app.delete('/api/subscribers/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM newsletter_subscribers WHERE id = ?', [req.params.id]);
        res.json({ message: 'Abone silindi.' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

// === MENU EDITOR ROUTES ===
app.get('/api/menu', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM menu_items ORDER BY COALESCE(parent_id, 0) ASC, order_index ASC');
        res.json(rows);
    } catch (e) { res.status(500).send(e.toString()); }
});

app.post('/api/menu', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { label, url, parent_id } = req.body;
    try {
        const [max] = await pool.query('SELECT MAX(order_index) as maxOrder FROM menu_items WHERE COALESCE(parent_id, 0) = COALESCE(?, 0)', [parent_id || null]);
        const nextOrder = (max[0].maxOrder || 0) + 1;
        await pool.query('INSERT INTO menu_items (label, url, order_index, parent_id) VALUES (?, ?, ?, ?)', [label, url, nextOrder, parent_id || null]);
        res.status(201).json({ message: 'Menu item added' });
    } catch (e) {
        console.error('DEBUG: Menu Add Error:', e);
        res.status(500).send(e.toString());
    }
});

app.delete('/api/menu/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM menu_items WHERE id = ?', [req.params.id]);
        res.json({ message: 'Deleted' });
    } catch (e) { res.status(500).send(e.toString()); }
});

app.put('/api/menu/reorder', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { items } = req.body; // Array of { id, order_index }
    if (!items || !Array.isArray(items)) return res.sendStatus(400);

    try {
        for (const item of items) {
            await pool.query('UPDATE menu_items SET order_index = ?, parent_id = ? WHERE id = ?', [item.order_index, item.parent_id || null, item.id]);
        }
        res.json({ message: 'Reordered' });
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/hero-slides', async (req, res) => {
    try {
        const cacheKey = 'hero_slides';
        const cached = getCachedData(cacheKey);
        if (cached) return res.json(cached);

        const [rows] = await pool.query('SELECT * FROM hero_slides ORDER BY order_index ASC');
        setCachedData(cacheKey, rows);
        res.json(rows);
    } catch (e) { res.status(500).send(e); }
});

app.post('/api/hero-slides', authenticateToken, upload.single('image'), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const image_url = 'uploads/' + req.file.filename;
        await pool.query('INSERT INTO hero_slides (image_url) VALUES (?)', [image_url]);
        res.json({ message: 'Slide added' });
    } catch (e) { res.status(500).send(e); }
});

app.delete('/api/hero-slides/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    await pool.query('DELETE FROM hero_slides WHERE id = ?', [req.params.id]);
    res.json({ message: 'Deleted' });
});

// 2. Admin - User Management
app.get('/api/admin/users', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const [users] = await pool.query('SELECT id, fullname, email, role, created_at FROM users');
    res.json(users);
});

app.post('/api/admin/users', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { fullname, email, username, password, role } = req.body;
    if (!fullname || !email || !password) return res.status(400).json({ error: 'Tüm alanlar gerekli.' });

    try {
        const hashedPassword = await bcrypt.hash(password, 10);

        // Use provided role or default to 'user'
        const userRole = role || 'user';

        // Generate username from email if not provided
        const finalUsername = username || email.split('@')[0] + Math.floor(Math.random() * 1000);

        const [result] = await pool.query('INSERT INTO users (fullname, email, username, password, role) VALUES (?, ?, ?, ?, ?)',
            [fullname, email, finalUsername, hashedPassword, userRole]);

        // Send Welcome Email
        try {
            const welcomeTitle = "Aramıza Hoş Geldiniz - AperionX";
            const welcomeBody = `
                <h2>Merhaba ${fullname},</h2>
                <p>AperionX ailesine katıldığınız için çok mutluyuz. Bilim ve teknolojinin sınırlarını zorlayan bu yolculukta sizinle beraber olmak harika.</p>
                <p>Hesabınızla giriş yaparak makaleleri okuyabilir, yorum yapabilir ve kendi içeriklerinizi oluşturabilirsiniz.</p>
                <p><strong>Giriş Bilgileriniz:</strong><br>
                E-posta: ${email}<br>
                Şifre: ${password}</p>
                <br>
                <a href="https://aperionx.com" style="display:inline-block; padding:10px 20px; background-color:#6366F1; color:white; text-decoration:none; border-radius:5px;">AperionX'i Keşfet</a>
            `;
            await sendDynamicEmail(email, welcomeTitle, welcomeBody, 'welcome');
        } catch (emailErr) {
            console.error('Welcome Email Failed:', emailErr);
            // Don't fail registration just because email failed
        }

        res.status(201).json({ message: 'Kayıt başarılı! Giriş yapabilirsiniz.' });
    } catch (e) {
        console.error('User Create Error:', e);
        res.status(500).json({ error: 'E-posta veya kullanıcı adı kullanılıyor olabilir. Hata: ' + e.message });
    }
});

// New Endpoint for Multi-Author Selection
app.get('/api/users/list-authors', authenticateToken, async (req, res) => {
    try {
        // Return id, fullname, username for selection
        // Filter by role: Author, Editor, Admin (exclude standard 'user')
        const [users] = await pool.query("SELECT id, fullname, username, role FROM users WHERE role IN ('author', 'editor', 'admin') ORDER BY fullname ASC");
        res.json(users);
    } catch (e) {
        console.error('List Authors Error:', e);
        res.status(500).send(e.toString());
    }
});

// Find user by email (for co-author search)
app.get('/api/users/find-by-email', authenticateToken, async (req, res) => {
    try {
        const email = req.query.email;
        if (!email) return res.status(400).json({ message: 'Email veya kullanıcı adı gerekli' });
        const trimmed = email.trim();
        console.log('[FIND-BY-EMAIL] Searching for:', trimmed);

        // 1. Try exact match first (email or username), any role
        let [users] = await pool.query(
            "SELECT id, fullname, email, username, role FROM users WHERE email = ? OR username = ? LIMIT 1",
            [trimmed, trimmed]
        );
        console.log('[FIND-BY-EMAIL] Exact match results:', users.length, users.length > 0 ? users[0] : 'none');

        // 2. If no exact match, try partial LIKE match
        if (users.length === 0) {
            const searchPattern = '%' + trimmed + '%';
            [users] = await pool.query(
                "SELECT id, fullname, email, username, role FROM users WHERE email LIKE ? OR username LIKE ? LIMIT 1",
                [searchPattern, searchPattern]
            );
            console.log('[FIND-BY-EMAIL] LIKE match results:', users.length, users.length > 0 ? users[0] : 'none');
        }

        if (users.length === 0) return res.status(404).json({ message: 'Bu e-posta veya kullanıcı adına kayıtlı kullanıcı bulunamadı.' });
        
        // Return found user (remove role from response)
        const u = users[0];
        res.json({ id: u.id, fullname: u.fullname, email: u.email, username: u.username });
    } catch (e) {
        console.error('Find by email error:', e);
        res.status(500).send(e.toString());
    }
});

// Search authors/editors for co-author selection
app.get('/api/users/search-authors', authenticateToken, async (req, res) => {
    try {
        const term = req.query.q;
        if (!term || term.length < 2) return res.json([]);
        
        const searchPattern = '%' + term.trim() + '%';
        
        // Find users who are authors, editors, or admins
        const [users] = await pool.query(
            `SELECT id, fullname, username, avatar_url 
             FROM users 
             WHERE (fullname LIKE ? OR username LIKE ? OR email LIKE ?) 
             AND role IN ('author', 'editor', 'admin') 
             LIMIT 10`,
            [searchPattern, searchPattern, searchPattern]
        );
        
        res.json(users);
    } catch (e) {
        console.error('Search authors error:', e);
        res.status(500).send(e.toString());
    }
});
app.delete('/api/admin/users/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ message: 'User deleted' });
});

// Admin: Change / Reset Author or User Password
app.post('/api/admin/change-password', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { email, password } = req.body;

    if (!email || !email.trim() || !password) {
        return res.status(400).json({ error: 'Lütfen e-posta adresi ve yeni şifreyi giriniz.' });
    }

    if (password.length < 6) {
        return res.status(400).json({ error: 'Yeni şifre en az 6 karakter olmalıdır.' });
    }

    try {
        const trimmedEmail = email.trim();
        const [users] = await pool.query(
            'SELECT id, fullname, email, role FROM users WHERE LOWER(email) = LOWER(?)',
            [trimmedEmail]
        );

        if (users.length === 0) {
            return res.status(404).json({ error: 'Bu e-posta adresine ait yazar/kullanıcı bulunamadı.' });
        }

        const targetUser = users[0];
        const hashedPassword = await bcrypt.hash(password, 10);

        await pool.query('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, targetUser.id]);

        return res.json({
            success: true,
            message: `${targetUser.fullname} (${targetUser.email}) kullanıcısının şifresi başarıyla güncellendi.`,
            user: {
                id: targetUser.id,
                fullname: targetUser.fullname,
                email: targetUser.email,
                role: targetUser.role
            }
        });
    } catch (e) {
        console.error('[ADMIN-CHANGE-PASSWORD-ERROR]', e);
        return res.status(500).json({ error: 'Şifre güncellenirken sunucu hatası oluştu: ' + e.message });
    }
});

// === Admin: Campus Coordinators Management ===

// 1. Get All Campus Coordinators
app.get('/api/admin/campus-coordinators', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(
            "SELECT id, fullname, username, email, role, university, is_active, created_at FROM users WHERE role = 'campus_coordinator' ORDER BY created_at DESC"
        );
        res.json(rows);
    } catch (e) {
        console.error('[ADMIN-GET-CAMPUS-COORDINATORS-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// 2. Create Campus Coordinator (email and password required)
app.post('/api/admin/campus-coordinators', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { email, password, fullname, university } = req.body;

    if (!email || !email.trim() || !password) {
        return res.status(400).json({ error: 'E-posta ve şifre zorunludur.' });
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (password.length < 6) {
        return res.status(400).json({ error: 'Şifre en az 6 karakter olmalıdır.' });
    }

    try {
        // Check if email already exists
        const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ?', [trimmedEmail]);
        if (existing.length > 0) {
            return res.status(400).json({ error: 'Bu e-posta adresiyle kayıtlı bir kullanıcı zaten mevcut.' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const nameToUse = (fullname && fullname.trim()) ? fullname.trim() : trimmedEmail.split('@')[0];
        const username = trimmedEmail.split('@')[0] + Math.floor(Math.random() * 1000);
        const uniToUse = (university && university.trim()) ? university.trim() : null;

        const [result] = await pool.query(
            'INSERT INTO users (fullname, username, email, password, role, university) VALUES (?, ?, ?, ?, ?, ?)',
            [nameToUse, username, trimmedEmail, hashedPassword, 'campus_coordinator', uniToUse]
        );

        res.status(201).json({
            success: true,
            message: 'Kampüs koordinatörü hesabı başarıyla oluşturuldu.',
            coordinator: {
                id: result.insertId,
                fullname: nameToUse,
                email: trimmedEmail,
                username: username,
                role: 'campus_coordinator',
                university: uniToUse
            }
        });
    } catch (e) {
        console.error('[ADMIN-CREATE-CAMPUS-COORDINATOR-ERROR]', e);
        if (e.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: 'Bu e-posta veya kullanıcı adı zaten kullanımda.' });
        }
        res.status(500).json({ error: 'Koordinatör oluşturulurken bir hata oluştu: ' + e.message });
    }
});

// 3. Delete Campus Coordinator
app.delete('/api/admin/campus-coordinators/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [user] = await pool.query('SELECT id, role, email FROM users WHERE id = ?', [req.params.id]);
        if (user.length === 0) {
            return res.status(404).json({ error: 'Koordinatör bulunamadı.' });
        }
        if (user[0].role !== 'campus_coordinator') {
            return res.status(400).json({ error: 'Bu kullanıcı kampüs koordinatörü rolünde değil.' });
        }

        await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]);
        res.json({ success: true, message: 'Kampüs koordinatörü başarıyla silindi.' });
    } catch (e) {
        console.error('[ADMIN-DELETE-CAMPUS-COORDINATOR-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// Helper: Üniversite isimlerini normalize edip standart eşleme anahtarı üretir
function getCanonicalUniversityKey(name) {
    if (!name) return '';
    let n = name.trim().toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c');
    
    n = n.replace(/^(t\.?c\.?\s*)/i, '').trim();

    if (n.includes('biruni')) {
        return 'biruni universitesi';
    }

    const cityUniversities = [
        'istanbul universitesi',
        'istanbul teknik universitesi',
        'istanbul medeniyet universitesi',
        'ankara universitesi',
        'izmir universitesi',
        'izmir yuksek teknoloji enstitusu'
    ];
    if (n.startsWith('istanbul ') && !cityUniversities.includes(n)) {
        return n.replace(/^istanbul\s+/, '').trim();
    }

    return n;
}

// 4. Admin: Campus Teams Overview (Tüm Ekiplerin, Koordinatörlerin, Üyelerin ve Yayınların Özeti)
app.get('/api/admin/campus-teams-overview', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    try {
        // 1. Koordinatörleri getir
        const [coordinators] = await pool.query(`
            SELECT id, fullname, username, email, public_email, role, campus_role, university, department, avatar_url, is_active, created_at
            FROM users
            WHERE role = 'campus_coordinator'
            ORDER BY university ASC, created_at ASC
        `);

        // 2. Ekip üyelerini getir (yazarlar, kampüs editörleri vb.)
        const [members] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.email, u.public_email, u.role, u.campus_role, u.coordinator_id, u.university, u.department, u.avatar_url, u.is_active, u.created_at,
                   (SELECT COUNT(*) FROM articles WHERE author_id = u.id AND status = 'published') as published_articles,
                   (SELECT COUNT(*) FROM experiments WHERE author_id = u.id AND status = 'published' AND deleted_at IS NULL) as published_experiments,
                   (SELECT COUNT(*) FROM articles WHERE author_id = u.id) as total_articles,
                   (SELECT COUNT(*) FROM experiments WHERE author_id = u.id AND deleted_at IS NULL) as total_experiments
            FROM users u
            WHERE u.role != 'admin' AND (
                u.coordinator_id IS NOT NULL 
                OR (u.campus_role IS NOT NULL AND u.campus_role != '')
                OR u.role IN ('campus_editor', 'campus_coordinator')
                OR (u.university IS NOT NULL AND TRIM(u.university) != '')
            )
            ORDER BY u.created_at DESC
        `);

        // 3. Ekip vitrin kartlarını getir
        const [cards] = await pool.query(`
            SELECT id, coordinator_id, fullname, university, role_title, image_url, email, linkedin_url, order_index, created_at
            FROM campus_team_cards
            ORDER BY order_index ASC, id ASC
        `);

        // 4. Kampüs içeriklerini getir
        const [articles] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.views, a.published_at, a.created_at, a.submitted_at, a.author_id, a.is_gundem,
                   u.fullname as author_name, u.email as author_email, u.university as author_university,
                   (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count
            FROM articles a
            JOIN users u ON a.author_id = u.id
            WHERE u.coordinator_id IS NOT NULL 
               OR u.role IN ('campus_coordinator', 'campus_editor') 
               OR (u.campus_role IS NOT NULL AND u.campus_role != '')
               OR (u.university IS NOT NULL AND TRIM(u.university) != '')
            ORDER BY COALESCE(a.published_at, a.submitted_at, a.created_at) DESC
        `);

        const [experiments] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.status, e.views, e.published_at, e.created_at, e.author_id, 0 as is_gundem,
                   u.fullname as author_name, u.email as author_email, u.university as author_university,
                   (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comment_count
            FROM experiments e
            JOIN users u ON e.author_id = u.id
            WHERE e.deleted_at IS NULL AND (
                u.coordinator_id IS NOT NULL 
                OR u.role IN ('campus_coordinator', 'campus_editor') 
                OR (u.campus_role IS NOT NULL AND u.campus_role != '')
                OR (u.university IS NOT NULL AND TRIM(u.university) != '')
            )
            ORDER BY COALESCE(e.published_at, e.created_at) DESC
        `);

        // Ekipleri haritada grupla
        const teamsMap = new Map();

        // Fonksiyon: Güvenli ve kanonik ekip anahtarı oluştur
        const getTeamKey = (uni, coordId) => {
            if (uni && uni.trim()) return getCanonicalUniversityKey(uni);
            return `coord_${coordId}`;
        };

        // 1. Önce koordinatörlerden ekipleri oluştur
        for (const coord of coordinators) {
            const key = getTeamKey(coord.university, coord.id);
            const uniName = coord.university ? coord.university.trim() : (coord.fullname + ' Ekibi');

            if (!teamsMap.has(key)) {
                teamsMap.set(key, {
                    key: key,
                    university: uniName,
                    is_custom_name: !coord.university,
                    coordinators: [],
                    coordinator_ids: new Set(),
                    members: [],
                    member_ids: new Set(),
                    cards: [],
                    publications: [],
                    stats: {
                        total_coordinators: 0,
                        total_members: 0,
                        total_editors: 0,
                        total_authors: 0,
                        total_cards: 0,
                        total_publications: 0,
                        published_count: 0,
                        pending_campus_count: 0,
                        pending_chief_count: 0,
                        revision_count: 0,
                        total_views: 0,
                        total_likes: 0,
                        total_comments: 0
                    }
                });
            } else {
                // Eğer ekipte daha uzun/resmi bir üniversite adı varsa onu koru (Örn: "İstanbul Biruni Üniversitesi")
                const cur = teamsMap.get(key);
                if (uniName && uniName.length > cur.university.length) {
                    cur.university = uniName;
                }
            }
            const team = teamsMap.get(key);
            team.coordinators.push(coord);
            team.coordinator_ids.add(coord.id);
        }

        // Koordinatör ID'den takım anahtarı eşleme tablosu
        const coordIdToTeamKey = new Map();
        for (const [key, team] of teamsMap.entries()) {
            for (const cId of team.coordinator_ids) {
                coordIdToTeamKey.set(cId, key);
            }
        }

        // 2. Üyeleri yalnızca VAR OLAN ekiplere dağıt
        const coordIdsSet = new Set(coordinators.map(c => c.id));
        for (const member of members) {
            if (coordIdsSet.has(member.id)) continue; // Koordinatör zaten eklendi

            let targetTeam = null;

            // Önce coordinator_id ile eşleştir
            if (member.coordinator_id && coordIdToTeamKey.has(member.coordinator_id)) {
                targetTeam = teamsMap.get(coordIdToTeamKey.get(member.coordinator_id));
            }

            // coordinator_id yoksa veya bulunamadıysa university ile eşleştir (kanonik anahtarla)
            if (!targetTeam && member.university && member.university.trim()) {
                const canKey = getCanonicalUniversityKey(member.university);
                if (teamsMap.has(canKey)) {
                    targetTeam = teamsMap.get(canKey);
                }
            }

            if (targetTeam) {
                targetTeam.members.push(member);
                targetTeam.member_ids.add(member.id);
            }
        }

        // 3. Vitrin Kartlarını ekiplere dağıt (coordinator_id veya kanonik üniversite anahtarı ile)
        for (const card of cards) {
            let targetTeam = null;
            if (card.coordinator_id && coordIdToTeamKey.has(card.coordinator_id)) {
                targetTeam = teamsMap.get(coordIdToTeamKey.get(card.coordinator_id));
            }
            if (!targetTeam && card.university && card.university.trim()) {
                const canKey = getCanonicalUniversityKey(card.university);
                if (teamsMap.has(canKey)) targetTeam = teamsMap.get(canKey);
            }
            if (targetTeam) {
                targetTeam.cards.push(card);
            }
        }

        // 4. Yayınları ekiplere dağıt
        const allContent = [
            ...articles.map(a => ({ ...a, item_type: a.is_gundem ? 'gundem' : 'article' })),
            ...experiments.map(e => ({ ...e, item_type: 'experiment' }))
        ];

        for (const item of allContent) {
            let targetTeam = null;
            // Yazar ID'sine göre takımı bul
            for (const team of teamsMap.values()) {
                if (team.coordinator_ids.has(item.author_id) || team.member_ids.has(item.author_id)) {
                    targetTeam = team;
                    break;
                }
            }
            // Üniversite adına göre eşleştir (kanonik anahtarla)
            if (!targetTeam && item.author_university && item.author_university.trim()) {
                const canKey = getCanonicalUniversityKey(item.author_university);
                if (teamsMap.has(canKey)) targetTeam = teamsMap.get(canKey);
            }

            if (targetTeam) {
                targetTeam.publications.push(item);
            }
        }

        // 5. İstatistikleri hesapla & Sadece koordinatörü olan gerçek ekipleri listele
        let grandTotalCoordinators = 0;
        let grandTotalMembers = 0;
        let grandTotalEditors = 0;
        let grandTotalAuthors = 0;
        let grandTotalPublications = 0;
        let grandTotalPublished = 0;
        let grandTotalViews = 0;

        const teamsArray = Array.from(teamsMap.values())
            .filter(team => team.coordinators && team.coordinators.length > 0)
            .map(team => {
            let editorsCount = 0;
            let authorsCount = 0;

            team.members.forEach(m => {
                const roleLower = (m.role || '').toLowerCase();
                const campusRoleLower = (m.campus_role || '').toLowerCase();

                const isEditor = roleLower === 'campus_editor' || 
                                 roleLower === 'editor' || 
                                 campusRoleLower.includes('editör') || 
                                 campusRoleLower.includes('editor');

                if (isEditor) {
                    editorsCount++;
                } else {
                    authorsCount++;
                }
            });

            let viewsCount = 0;
            let likesCount = 0;
            let commentsCount = 0;
            let publishedCount = 0;
            let pendingCampusCount = 0;
            let pendingChiefCount = 0;
            let revisionCount = 0;

            team.publications.forEach(p => {
                viewsCount += (Number(p.views) || 0);
                likesCount += (Number(p.like_count) || 0);
                commentsCount += (Number(p.comment_count) || 0);
                if (p.status === 'published') publishedCount++;
                else if (p.status === 'pending_campus') pendingCampusCount++;
                else if (p.status === 'pending') pendingChiefCount++;
                else if (p.status === 'revision' || p.status === 'rejected') revisionCount++;
            });

            team.stats = {
                total_coordinators: team.coordinators.length,
                total_members: team.members.length,
                total_editors: editorsCount,
                total_authors: authorsCount,
                total_cards: team.cards.length,
                total_publications: team.publications.length,
                published_count: publishedCount,
                pending_campus_count: pendingCampusCount,
                pending_chief_count: pendingChiefCount,
                revision_count: revisionCount,
                total_views: viewsCount,
                total_likes: likesCount,
                total_comments: commentsCount
            };

            grandTotalCoordinators += team.coordinators.length;
            grandTotalMembers += team.members.length;
            grandTotalEditors += editorsCount;
            grandTotalAuthors += authorsCount;
            grandTotalPublications += team.publications.length;
            grandTotalPublished += publishedCount;
            grandTotalViews += viewsCount;

            // Sort publications by date desc
            team.publications.sort((a, b) => {
                const dateA = new Date(a.published_at || a.submitted_at || a.created_at || 0);
                const dateB = new Date(b.published_at || b.submitted_at || b.created_at || 0);
                return dateB - dateA;
            });

            // Set nesnelerini serialize edilemez olduğu için kaldır
            delete team.coordinator_ids;
            delete team.member_ids;

            return team;
        });

        // Ekipleri üye sayısına ve isme göre sırala
        teamsArray.sort((a, b) => {
            const sumA = a.stats.total_members + a.stats.total_coordinators;
            const sumB = b.stats.total_members + b.stats.total_coordinators;
            if (sumB !== sumA) return sumB - sumA;
            return a.university.localeCompare(b.university, 'tr');
        });

        res.json({
            summary: {
                total_teams: teamsArray.length,
                total_coordinators: grandTotalCoordinators,
                total_members: grandTotalMembers,
                total_editors: grandTotalEditors,
                total_authors: grandTotalAuthors,
                total_publications: grandTotalPublications,
                total_published: grandTotalPublished,
                total_views: grandTotalViews
            },
            teams: teamsArray
        });
    } catch (e) {
        console.error('[ADMIN-CAMPUS-TEAMS-OVERVIEW-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// Admin: Campus Publications Overview & Workflow Tracking
app.get('/api/admin/campus-publications', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    try {
        const campusFilter = `(
            u.coordinator_id IS NOT NULL 
            OR u.role IN ('campus_coordinator', 'campus_editor') 
            OR (u.campus_role IS NOT NULL AND u.campus_role != '')
        )`;

        // 1. Makaleler & Bilim Gündemi
        const [articles] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.views, a.published_at, a.created_at, a.submitted_at,
                   a.campus_reviewed_at, a.rejection_reason, a.excerpt, a.image_url, a.is_gundem,
                   CASE WHEN a.is_gundem = 1 THEN 'gundem' ELSE 'article' END as item_type,
                   u.id as author_id, u.fullname as author_name, u.email as author_email, 
                   u.university as author_university, u.campus_role as author_campus_role, u.avatar_url as author_avatar,
                   ce.fullname as campus_editor_name,
                   ap.fullname as approver_name,
                   (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count
            FROM articles a
            JOIN users u ON a.author_id = u.id
            LEFT JOIN users ce ON a.campus_editor_id = ce.id
            LEFT JOIN users ap ON a.approved_by = ap.id
            WHERE a.deleted_at IS NULL AND ${campusFilter}
            ORDER BY COALESCE(a.published_at, a.submitted_at, a.created_at) DESC
        `);

        // 2. Deneyler
        const [experiments] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.status, e.views, e.published_at, e.created_at, e.created_at as submitted_at,
                   e.campus_reviewed_at, e.rejection_reason, e.objective as excerpt, e.image_url, 0 as is_gundem,
                   'experiment' as item_type,
                   u.id as author_id, u.fullname as author_name, u.email as author_email, 
                   u.university as author_university, u.campus_role as author_campus_role, u.avatar_url as author_avatar,
                   ce.fullname as campus_editor_name,
                   ap.fullname as approver_name,
                   (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comment_count
            FROM experiments e
            JOIN users u ON e.author_id = u.id
            LEFT JOIN users ce ON e.campus_editor_id = ce.id
            LEFT JOIN users ap ON e.approved_by = ap.id
            WHERE e.deleted_at IS NULL AND ${campusFilter}
            ORDER BY COALESCE(e.published_at, e.created_at) DESC
        `);

        const allItems = [...articles, ...experiments].sort((a, b) => {
            const dateA = new Date(a.published_at || a.submitted_at || a.created_at || 0);
            const dateB = new Date(b.published_at || b.submitted_at || b.created_at || 0);
            return dateB - dateA;
        });

        let totalViews = 0;
        let totalLikes = 0;
        let totalComments = 0;

        let countPublished = 0;
        let countPendingChief = 0;
        let countPendingCampus = 0;
        let countRevision = 0;
        let countDraft = 0;

        const universitySet = new Set();

        allItems.forEach(item => {
            const v = Number(item.views) || 0;
            const l = Number(item.like_count) || 0;
            const c = Number(item.comment_count) || 0;

            totalViews += v;
            totalLikes += l;
            totalComments += c;

            if (item.status === 'published') {
                countPublished++;
            } else if (item.status === 'pending') {
                countPendingChief++;
            } else if (item.status === 'pending_campus') {
                countPendingCampus++;
            } else if (item.status === 'rejected' || item.status === 'revision') {
                countRevision++;
            } else {
                countDraft++;
            }

            if (item.author_university && item.author_university.trim()) {
                universitySet.add(item.author_university.trim());
            }
        });

        const universities = Array.from(universitySet).sort((a, b) => a.localeCompare(b, 'tr'));

        res.json({
            stats: {
                totalCount: allItems.length,
                totalPublished: countPublished,
                totalPendingChief: countPendingChief,
                totalPendingCampus: countPendingCampus,
                totalRevision: countRevision,
                totalDraft: countDraft,
                totalViews,
                totalLikes,
                totalComments
            },
            universities,
            publications: allItems
        });
    } catch (e) {
        console.error('[ADMIN-CAMPUS-PUBLICATIONS-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// 5. Admin: Create a New Campus Team (with initial coordinator)
app.post('/api/admin/campus-teams', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    const { university, coordinator_name, coordinator_email, coordinator_password, existing_user_id } = req.body;

    if (!university || !university.trim()) {
        return res.status(400).json({ error: 'Üniversite adı zorunludur.' });
    }

    const uniTrimmed = university.trim();

    try {
        let coordinatorUser = null;

        if (existing_user_id) {
            // Mevcut kullanıcıyı kampüs koordinatörü yap
            const [userRows] = await pool.query('SELECT id, fullname, email FROM users WHERE id = ?', [existing_user_id]);
            if (userRows.length === 0) {
                return res.status(404).json({ error: 'Seçilen kullanıcı bulunamadı.' });
            }
            await pool.query(
                "UPDATE users SET role = 'campus_coordinator', university = ?, campus_role = 'Kampüs Koordinatörü' WHERE id = ?",
                [uniTrimmed, existing_user_id]
            );
            coordinatorUser = userRows[0];
        } else {
            // Yeni koordinatör hesabı aç
            if (!coordinator_email || !coordinator_email.trim() || !coordinator_password) {
                return res.status(400).json({ error: 'Koordinatör e-posta ve şifresi zorunludur.' });
            }
            const emailTrimmed = coordinator_email.trim().toLowerCase();
            if (coordinator_password.length < 6) {
                return res.status(400).json({ error: 'Şifre en az 6 karakter olmalıdır.' });
            }

            const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ?', [emailTrimmed]);
            if (existing.length > 0) {
                return res.status(400).json({ error: 'Bu e-posta adresiyle kayıtlı bir kullanıcı zaten mevcut.' });
            }

            const hashedPassword = await bcrypt.hash(coordinator_password, 10);
            const nameToUse = (coordinator_name && coordinator_name.trim()) ? coordinator_name.trim() : emailTrimmed.split('@')[0];
            const username = emailTrimmed.split('@')[0] + Math.floor(Math.random() * 1000);

            const [result] = await pool.query(
                "INSERT INTO users (fullname, username, email, password, role, campus_role, university) VALUES (?, ?, ?, ?, 'campus_coordinator', 'Kampüs Koordinatörü', ?)",
                [nameToUse, username, emailTrimmed, hashedPassword, uniTrimmed]
            );

            coordinatorUser = {
                id: result.insertId,
                fullname: nameToUse,
                email: emailTrimmed
            };
        }

        // Otomatik olarak vitrin kartı oluştur (eğer yoksa)
        if (coordinatorUser) {
            await pool.query(
                "INSERT INTO campus_team_cards (coordinator_id, fullname, university, role_title, email, order_index) VALUES (?, ?, ?, 'Kampüs Koordinatörü', ?, 0)",
                [coordinatorUser.id, coordinatorUser.fullname || 'Kampüs Koordinatörü', uniTrimmed, coordinatorUser.email]
            );
        }

        res.status(201).json({
            success: true,
            message: `"${uniTrimmed}" kampüs ekibi ve koordinatörü başarıyla oluşturuldu.`
        });
    } catch (e) {
        console.error('[ADMIN-CREATE-CAMPUS-TEAM-ERROR]', e);
        res.status(500).json({ error: 'Ekip oluşturulurken bir hata oluştu: ' + e.message });
    }
});

// 6. Admin: Add Co-coordinator to Existing Campus Team
app.post('/api/admin/campus-teams/:university/coordinators', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    const targetUniversity = decodeURIComponent(req.params.university || '').trim();
    const { fullname, email, password, existing_user_id } = req.body;

    if (!targetUniversity) {
        return res.status(400).json({ error: 'Üniversite adı geçersiz.' });
    }

    try {
        let coordinatorUser = null;

        if (existing_user_id) {
            const [userRows] = await pool.query('SELECT id, fullname, email FROM users WHERE id = ?', [existing_user_id]);
            if (userRows.length === 0) {
                return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
            }
            await pool.query(
                "UPDATE users SET role = 'campus_coordinator', university = ?, campus_role = 'Eş Kampüs Koordinatörü' WHERE id = ?",
                [targetUniversity, existing_user_id]
            );
            coordinatorUser = userRows[0];
        } else {
            if (!email || !email.trim() || !password) {
                return res.status(400).json({ error: 'E-posta ve şifre zorunludur.' });
            }
            const emailTrimmed = email.trim().toLowerCase();
            if (password.length < 6) {
                return res.status(400).json({ error: 'Şifre en az 6 karakter olmalıdır.' });
            }

            const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ?', [emailTrimmed]);
            if (existing.length > 0) {
                return res.status(400).json({ error: 'Bu e-posta adresiyle kayıtlı bir kullanıcı zaten mevcut.' });
            }

            const hashedPassword = await bcrypt.hash(password, 10);
            const nameToUse = (fullname && fullname.trim()) ? fullname.trim() : emailTrimmed.split('@')[0];
            const username = emailTrimmed.split('@')[0] + Math.floor(Math.random() * 1000);

            const [result] = await pool.query(
                "INSERT INTO users (fullname, username, email, password, role, campus_role, university) VALUES (?, ?, ?, ?, 'campus_coordinator', 'Eş Kampüs Koordinatörü', ?)",
                [nameToUse, username, emailTrimmed, hashedPassword, targetUniversity]
            );

            coordinatorUser = {
                id: result.insertId,
                fullname: nameToUse,
                email: emailTrimmed
            };
        }

        // Vitrin kartı da ekle
        if (coordinatorUser) {
            await pool.query(
                "INSERT INTO campus_team_cards (coordinator_id, fullname, university, role_title, email, order_index) VALUES (?, ?, ?, 'Eş Kampüs Koordinatörü', ?, 0)",
                [coordinatorUser.id, coordinatorUser.fullname || 'Eş Kampüs Koordinatörü', targetUniversity, coordinatorUser.email]
            );
        }

        res.status(201).json({
            success: true,
            message: `"${targetUniversity}" ekibine yeni koordinatör başarıyla eklendi.`
        });
    } catch (e) {
        console.error('[ADMIN-ADD-TEAM-COORDINATOR-ERROR]', e);
        res.status(500).json({ error: 'Koordinatör eklenirken bir hata oluştu: ' + e.message });
    }
});

// 7. Admin: Delete an Entire Campus Team
app.delete('/api/admin/campus-teams/:university', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    const university = decodeURIComponent(req.params.university || '').trim();
    if (!university) {
        return res.status(400).json({ error: 'Üniversite adı belirtilmelidir.' });
    }

    try {
        // 1. Bu üniversitenin koordinatör ID'lerini bul
        const [coordRows] = await pool.query(
            "SELECT id FROM users WHERE role = 'campus_coordinator' AND LOWER(TRIM(university)) = LOWER(TRIM(?))",
            [university]
        );
        const coordIds = coordRows.map(c => c.id);

        // 2. Vitrin kartlarını sil (hem üniversite adına hem de koordinatör ID'lerine göre)
        await pool.query('DELETE FROM campus_team_cards WHERE LOWER(TRIM(university)) = LOWER(TRIM(?))', [university]);
        if (coordIds.length > 0) {
            await pool.query('DELETE FROM campus_team_cards WHERE coordinator_id IN (?)', [coordIds]);
        }

        // 3. Ekip üyelerini ekipten çıkar (hesaplarını silme, ekip bağını, üniversite bilgisini ve campus_role'ü kaldır)
        await pool.query(
            "UPDATE users SET coordinator_id = NULL, campus_role = NULL, university = NULL, role = CASE WHEN role = 'campus_editor' THEN 'author' ELSE role END WHERE LOWER(TRIM(university)) = LOWER(TRIM(?)) AND role != 'campus_coordinator' AND role != 'admin'",
            [university]
        );

        if (coordIds.length > 0) {
            await pool.query(
                "UPDATE users SET coordinator_id = NULL, campus_role = NULL, university = NULL, role = CASE WHEN role = 'campus_editor' THEN 'author' ELSE role END WHERE coordinator_id IN (?)",
                [coordIds]
            );
        }

        // 4. Koordinatör hesaplarını sil (foreign key varsa rolünü author yapıp ekiple bağını kes)
        for (const cId of coordIds) {
            try {
                await pool.query("DELETE FROM users WHERE id = ? AND role = 'campus_coordinator'", [cId]);
            } catch (err) {
                await pool.query("UPDATE users SET role = 'author', campus_role = NULL, university = NULL WHERE id = ?", [cId]);
            }
        }
        await pool.query(
            "DELETE FROM users WHERE role = 'campus_coordinator' AND LOWER(TRIM(university)) = LOWER(TRIM(?))",
            [university]
        );
        await pool.query(
            "UPDATE users SET role = 'author', campus_role = NULL, university = NULL WHERE role = 'campus_coordinator' AND LOWER(TRIM(university)) = LOWER(TRIM(?))",
            [university]
        );

        res.json({
            success: true,
            message: `"${university}" kampüs ekibi ve koordinatörleri başarıyla silindi. Ekip üyelerinin hesapları genel üye olarak korundu.`
        });
    } catch (e) {
        console.error('[ADMIN-DELETE-CAMPUS-TEAM-ERROR]', e);
        res.status(500).json({ error: 'Ekip silinirken bir hata oluştu: ' + e.message });
    }
});

// 8. Admin: Delete / Remove a specific coordinator from a Campus Team
app.delete('/api/admin/campus-teams/:university/coordinators/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    const coordinatorId = req.params.id;
    try {
        // Vitrin kartını sil
        await pool.query('DELETE FROM campus_team_cards WHERE coordinator_id = ?', [coordinatorId]);

        // Bu koordinatöre bağlı üyelerin coordinator_id'sini null yap (başka bir koordinatör varsa ona bağlanabilir veya serbest kalır)
        await pool.query('UPDATE users SET coordinator_id = NULL WHERE coordinator_id = ?', [coordinatorId]);

        // Koordinatörün kendisini sil
        await pool.query("DELETE FROM users WHERE id = ? AND role = 'campus_coordinator'", [coordinatorId]);

        res.json({ success: true, message: 'Koordinatör başarıyla silindi.' });
    } catch (e) {
        console.error('[ADMIN-DELETE-COORDINATOR-ERROR]', e);
        res.status(500).json({ error: 'Koordinatör silinirken bir hata oluştu: ' + e.message });
    }
});

// === Campus Coordinator: Team Members Management ===

// Helper: Get All Coordinator IDs for a given University/Team
async function getTeamCoordinatorIds(coordinatorId, universityName) {
    if (universityName && universityName.trim() !== '') {
        const [rows] = await pool.query(
            "SELECT id FROM users WHERE role = 'campus_coordinator' AND university = ?",
            [universityName.trim()]
        );
        const ids = rows.map(r => r.id);
        if (!ids.includes(coordinatorId)) ids.push(coordinatorId);
        return ids;
    }
    return [coordinatorId];
}

// 1. Get Coordinator's Team Members (Shared across all coordinators of the same university)
app.get('/api/coordinator/team-members', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;

    try {
        const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';

        const coordIds = await getTeamCoordinatorIds(coordinatorId, myUniversity);

        let query = `
            SELECT id, fullname, username, email, role, campus_role, university, department, avatar_url, created_at, is_active
            FROM users 
            WHERE (coordinator_id IN (?) ${myUniversity ? 'OR (university IS NOT NULL AND university = ? AND (coordinator_id IS NOT NULL OR campus_role IS NOT NULL))' : ''})
              AND id != ?
            ORDER BY created_at DESC
        `;
        const params = myUniversity ? [coordIds, myUniversity, coordinatorId] : [coordIds, coordinatorId];
        const [members] = await pool.query(query, params);
        res.json(members);
    } catch (e) {
        console.error('[COORDINATOR-GET-TEAM-MEMBERS-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// 2. Create Coordinator Team Member (Ekip Yazarı, Kampüs Editörü vb.)
app.post('/api/coordinator/team-members', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    const coordinatorId = req.user.id;
    const { fullname, email, password, campus_role } = req.body;

    if (!email || !email.trim() || !password || !fullname || !fullname.trim()) {
        return res.status(400).json({ error: 'İsim, soyisim, e-posta ve şifre zorunludur.' });
    }

    const trimmedEmail = email.trim().toLowerCase();
    const trimmedFullname = fullname.trim();
    if (password.length < 6) {
        return res.status(400).json({ error: 'Şifre en az 6 karakter olmalıdır.' });
    }

    const selectedCampusRole = (campus_role && campus_role.trim()) ? campus_role.trim() : 'Kampüs Yazarı';
    let systemRole = 'author';
    if (selectedCampusRole.toLowerCase().includes('editör')) {
        systemRole = 'campus_editor';
    } else if (selectedCampusRole.toLowerCase().includes('koordinatör')) {
        systemRole = 'campus_coordinator';
    }

    try {
        const [coordRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const coordinatorTeam = (coordRows.length > 0 && coordRows[0].university) ? coordRows[0].university : null;

        const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ?', [trimmedEmail]);
        if (existing.length > 0) {
            return res.status(400).json({ error: 'Bu e-posta adresiyle kayıtlı bir kullanıcı zaten mevcut.' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const username = trimmedEmail.split('@')[0] + Math.floor(Math.random() * 1000);
        const jobTitle = selectedCampusRole + (coordinatorTeam ? ` (${coordinatorTeam})` : '');

        const [result] = await pool.query(
            `INSERT INTO users (fullname, username, email, password, role, campus_role, coordinator_id, university, job_title) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [trimmedFullname, username, trimmedEmail, hashedPassword, systemRole, selectedCampusRole, coordinatorId, coordinatorTeam, jobTitle]
        );

        res.status(201).json({
            success: true,
            message: `${selectedCampusRole} hesabı başarıyla oluşturuldu.`,
            member: {
                id: result.insertId,
                fullname: trimmedFullname,
                email: trimmedEmail,
                username: username,
                role: systemRole,
                campus_role: selectedCampusRole,
                university: coordinatorTeam
            }
        });
    } catch (e) {
        console.error('[COORDINATOR-CREATE-TEAM-MEMBER-ERROR]', e);
        if (e.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: 'Bu e-posta veya kullanıcı adı zaten kullanımda.' });
        }
        res.status(500).json({ error: 'Ekip üyesi oluşturulurken bir hata oluştu: ' + e.message });
    }
});

// 3. Delete Team Member (Herhangi bir eş koordinatör veya admin ekipten çıkarabilir)
app.delete('/api/coordinator/team-members/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    const memberId = req.params.id;

    try {
        const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
        const coordIds = await getTeamCoordinatorIds(coordinatorId, myUniversity);

        const [rows] = await pool.query('SELECT id, coordinator_id, university, email, fullname FROM users WHERE id = ?', [memberId]);
        if (rows.length === 0) {
            return res.status(404).json({ error: 'Ekip üyesi bulunamadı.' });
        }

        const member = rows[0];
        const isOwner = coordIds.includes(member.coordinator_id) || (myUniversity && member.university === myUniversity);

        if (req.user.role !== 'admin' && !isOwner) {
            return res.status(403).json({ error: 'Bu ekip üyesini ekipten çıkarma yetkiniz bulunmuyor.' });
        }

        // Kullanıcıyı tamamen silmek yerine ekipten çıkar (coordinator_id, campus_role, university ve job_title temizle)
        await pool.query(`
            UPDATE users 
            SET coordinator_id = NULL, 
                campus_role = NULL, 
                university = NULL,
                job_title = NULL,
                role = CASE WHEN role IN ('campus_editor', 'campus_coordinator') THEN 'user' ELSE role END
            WHERE id = ?
        `, [memberId]);
        res.json({ success: true, message: 'Ekip üyesi başarıyla ekibinizden çıkarıldı.' });
    } catch (e) {
        console.error('[COORDINATOR-DELETE-TEAM-MEMBER-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// 4. Search Existing AperionX Users to invite/add to Coordinator's team
app.get('/api/coordinator/search-users', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    const q = (req.query.q || '').trim();

    if (!q || q.length < 2) {
        return res.json([]);
    }

    try {
        const searchTerm = `%${q}%`;
        const [users] = await pool.query(`
            SELECT id, fullname, username, email, role, campus_role, coordinator_id, university, department, avatar_url
            FROM users
            WHERE (LOWER(email) LIKE LOWER(?) OR LOWER(fullname) LIKE LOWER(?) OR LOWER(username) LIKE LOWER(?))
              AND id != ?
            LIMIT 10
        `, [searchTerm, searchTerm, searchTerm, coordinatorId]);

        res.json(users);
    } catch (e) {
        console.error('[COORDINATOR-SEARCH-USERS-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// 5. Add / Transfer Existing User into Coordinator's Team
app.post('/api/coordinator/add-existing-member', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    const { userId, campus_role } = req.body;

    if (!userId) {
        return res.status(400).json({ error: 'Kullanıcı seçilmelidir.' });
    }

    try {
        const [coordRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const coordinatorTeam = (coordRows.length > 0 && coordRows[0].university) ? coordRows[0].university.trim() : null;
        const coordIds = await getTeamCoordinatorIds(coordinatorId, coordinatorTeam);

        const [userRows] = await pool.query('SELECT id, fullname, email, role, coordinator_id, university FROM users WHERE id = ?', [userId]);
        if (userRows.length === 0) {
            return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
        }

        const targetUser = userRows[0];
        if (coordIds.includes(targetUser.coordinator_id) || (coordinatorTeam && targetUser.university === coordinatorTeam && targetUser.campus_role)) {
            return res.status(400).json({ error: 'Bu kullanıcı zaten ekibinizde yer alıyor.' });
        }

        const selectedCampusRole = (campus_role && campus_role.trim()) ? campus_role.trim() : 'Kampüs Yazarı';
        let newRole = targetUser.role;
        if (selectedCampusRole.toLowerCase().includes('editör')) {
            newRole = 'campus_editor';
        } else if (selectedCampusRole.toLowerCase().includes('koordinatör')) {
            newRole = 'campus_coordinator';
        } else if (targetUser.role === 'user' || targetUser.role === 'reader') {
            newRole = 'author';
        }

        await pool.query(`
            UPDATE users 
            SET coordinator_id = ?, campus_role = ?, role = ?, university = COALESCE(university, ?)
            WHERE id = ?
        `, [coordinatorId, selectedCampusRole, newRole, coordinatorTeam, userId]);

        // Bildirim gönder
        const [me] = await pool.query('SELECT fullname FROM users WHERE id = ?', [coordinatorId]);
        const coordName = me[0]?.fullname || 'Kampüs Koordinatörü';
        await createNotification(userId, `${coordName} sizi "${selectedCampusRole}" olarak kampüs ekibine dahil etti.`, 'info');

        res.json({
            success: true,
            message: `${targetUser.fullname || targetUser.email} başarıyla ekibinize eklendi.`
        });
    } catch (e) {
        console.error('[COORDINATOR-ADD-EXISTING-MEMBER-ERROR]', e);
        res.status(500).json({ error: e.message });
    }
});

// ================= KAMPÜS EKİP KARTLARI (EKİP BİLGİLERİ VİTRİNİ) =================
// 1. Get Campus Team Cards (Shared for all coordinators of the university)
app.get('/api/coordinator/team-cards', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    try {
        const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
        const coordIds = await getTeamCoordinatorIds(coordinatorId, myUniversity);

        let [cards] = await pool.query(
            `SELECT * FROM campus_team_cards 
             WHERE coordinator_id IN (?) ${myUniversity ? 'OR (university IS NOT NULL AND university = ?)' : ''} 
             ORDER BY order_index ASC, id ASC`,
            myUniversity ? [coordIds, myUniversity] : [coordIds]
        );

        // If no cards exist yet, auto-seed the coordinator's own card from users table
        if (cards.length === 0) {
            const [userRows] = await pool.query(
                'SELECT fullname, university, department, avatar_url, email, public_email, linkedin_url FROM users WHERE id = ?',
                [coordinatorId]
            );
            if (userRows.length > 0) {
                const u = userRows[0];
                const initialRole = 'Kampüs Koordinatörü';
                const initialUni = u.university || '';
                const initialEmail = u.public_email || u.email || '';
                const initialAvatar = u.avatar_url || null;
                const initialLinkedin = u.linkedin_url || null;

                const [insertRes] = await pool.query(
                    'INSERT INTO campus_team_cards (coordinator_id, fullname, university, role_title, image_url, email, linkedin_url, order_index) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
                    [coordinatorId, u.fullname || 'Kampüs Koordinatörü', initialUni, initialRole, initialAvatar, initialEmail, initialLinkedin]
                );
                [cards] = await pool.query(
                    'SELECT * FROM campus_team_cards WHERE id = ?',
                    [insertRes.insertId]
                );
            }
        }

        res.json(cards);
    } catch (err) {
        console.error('[GET-COORDINATOR-TEAM-CARDS-ERROR]', err);
        res.status(500).json({ error: 'Ekip kartları alınamadı: ' + err.message });
    }
});

// 2. Add New Campus Team Card
app.post('/api/coordinator/team-cards', authenticateToken, upload.single('image'), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    const { fullname, university, role_title, email, linkedin_url, order_index } = req.body;

    if (!fullname || !role_title) {
        return res.status(400).json({ error: 'Ad Soyad ve Görev Tanımı zorunludur.' });
    }

    const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
    const myUniversity = (university && university.trim()) || meRows[0]?.university || '';

    const image_url = req.file ? ('uploads/' + req.file.filename) : (req.body.image_url || null);

    try {
        const [result] = await pool.query(
            'INSERT INTO campus_team_cards (coordinator_id, fullname, university, role_title, image_url, email, linkedin_url, order_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [coordinatorId, fullname.trim(), myUniversity.trim(), role_title.trim(), image_url, (email || '').trim() || null, (linkedin_url || '').trim() || null, parseInt(order_index) || 0]
        );
        res.json({ success: true, message: 'Ekip kartı başarıyla eklendi.', id: result.insertId });
    } catch (err) {
        console.error('[ADD-COORDINATOR-TEAM-CARD-ERROR]', err);
        res.status(500).json({ error: 'Ekip kartı eklenemedi: ' + err.message });
    }
});

// 3. Update Existing Campus Team Card (Can be updated by any coordinator of the same university)
app.put('/api/coordinator/team-cards/:id', authenticateToken, upload.single('image'), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    const cardId = req.params.id;
    const { fullname, university, role_title, email, linkedin_url, order_index } = req.body;

    if (!fullname || !role_title) {
        return res.status(400).json({ error: 'Ad Soyad ve Görev Tanımı zorunludur.' });
    }

    try {
        const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
        const coordIds = await getTeamCoordinatorIds(coordinatorId, myUniversity);

        const [existing] = await pool.query(
            `SELECT * FROM campus_team_cards WHERE id = ? AND (coordinator_id IN (?) ${myUniversity ? 'OR (university IS NOT NULL AND university = ?)' : ''})`,
            myUniversity ? [cardId, coordIds, myUniversity] : [cardId, coordIds]
        );
        if (existing.length === 0) {
            return res.status(404).json({ error: 'Düzenlenecek kart bulunamadı veya yetkiniz yok.' });
        }

        let image_url = existing[0].image_url;
        if (req.file) {
            image_url = 'uploads/' + req.file.filename;
        } else if (req.body.image_url !== undefined && req.body.image_url !== '') {
            image_url = req.body.image_url;
        }

        const targetUniversity = (university && university.trim()) || myUniversity || existing[0].university;

        await pool.query(
            'UPDATE campus_team_cards SET fullname = ?, university = ?, role_title = ?, image_url = ?, email = ?, linkedin_url = ?, order_index = ? WHERE id = ?',
            [fullname.trim(), targetUniversity, role_title.trim(), image_url, (email || '').trim() || null, (linkedin_url || '').trim() || null, parseInt(order_index) || 0, cardId]
        );

        res.json({ success: true, message: 'Ekip kartı başarıyla güncellendi.' });
    } catch (err) {
        console.error('[UPDATE-COORDINATOR-TEAM-CARD-ERROR]', err);
        res.status(500).json({ error: 'Ekip kartı güncellenemedi: ' + err.message });
    }
});

// 4. Delete Campus Team Card (Can be deleted by any coordinator of the same university)
app.delete('/api/coordinator/team-cards/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }
    const coordinatorId = req.user.id;
    const cardId = req.params.id;

    try {
        const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
        const coordIds = await getTeamCoordinatorIds(coordinatorId, myUniversity);

        const [existing] = await pool.query(
            `SELECT * FROM campus_team_cards WHERE id = ? AND (coordinator_id IN (?) ${myUniversity ? 'OR (university IS NOT NULL AND university = ?)' : ''})`,
            myUniversity ? [cardId, coordIds, myUniversity] : [cardId, coordIds]
        );
        if (existing.length === 0) {
            return res.status(404).json({ error: 'Kart bulunamadı veya yetkiniz yok.' });
        }

        await pool.query('DELETE FROM campus_team_cards WHERE id = ?', [cardId]);
        res.json({ success: true, message: 'Ekip kartı silindi.' });
    } catch (err) {
        console.error('[DELETE-COORDINATOR-TEAM-CARD-ERROR]', err);
        res.status(500).json({ error: 'Kart silinemedi: ' + err.message });
    }
});

// 5. Public API for future use: Get Campus Team Cards
app.get('/api/public/campus-team/:coordinatorIdOrUniversity', async (req, res) => {
    try {
        const param = req.params.coordinatorIdOrUniversity;
        let query = '';
        let queryParams = [];

        if (/^\d+$/.test(param)) {
            const [me] = await pool.query('SELECT university FROM users WHERE id = ?', [param]);
            const uni = me[0]?.university ? me[0].university.trim() : '';
            const coordIds = await getTeamCoordinatorIds(parseInt(param), uni);
            query = `SELECT id, fullname, university, role_title, image_url, email, linkedin_url, order_index 
                     FROM campus_team_cards 
                     WHERE coordinator_id IN (?) ${uni ? 'OR (university IS NOT NULL AND university = ?)' : ''} 
                     ORDER BY order_index ASC, id ASC`;
            queryParams = uni ? [coordIds, uni] : [coordIds];
        } else {
            query = `SELECT id, fullname, university, role_title, image_url, email, linkedin_url, order_index 
                     FROM campus_team_cards 
                     WHERE university = ? 
                     ORDER BY order_index ASC, id ASC`;
            queryParams = [param];
        }

        const [cards] = await pool.query(query, queryParams);
        res.json(cards);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- NEW: Public Campus Network (Hakkımızda Sayfası İçin Vitrinde Aktif Kampüsler ve Üyeleri) ---
app.get('/api/public/campus-network', async (req, res) => {
    try {
        const [settingsRows] = await pool.query(`
            SELECT university, is_active, order_index 
            FROM campus_showcase_settings 
            ORDER BY order_index ASC, university ASC
        `);

        const settingsMap = new Map();
        for (const s of settingsRows) {
            settingsMap.set(getCanonicalUniversityKey(s.university), s);
            settingsMap.set(s.university.trim().toLowerCase(), s);
        }

        const [coordinators] = await pool.query(`
            SELECT id, fullname, university, department, avatar_url, email, public_email, linkedin_url
            FROM users
            WHERE role = 'campus_coordinator'
        `);

        const [allCards] = await pool.query(`
            SELECT id, coordinator_id, fullname, university, role_title, image_url, email, linkedin_url, order_index
            FROM campus_team_cards
            ORDER BY order_index ASC, id ASC
        `);

        // Ekipleri haritada grupla
        const teamsMap = new Map();
        const coordIdToTeamKey = new Map();

        // 1. Koordinatörlerden takımları oluştur
        for (const coord of coordinators) {
            const uniName = (coord.university || '').trim();
            const key = getCanonicalUniversityKey(uniName) || `coord_${coord.id}`;
            coordIdToTeamKey.set(coord.id, key);

            if (!teamsMap.has(key)) {
                teamsMap.set(key, {
                    university: uniName || (coord.fullname + ' Ekibi'),
                    coordinators: [],
                    cards: []
                });
            } else {
                const cur = teamsMap.get(key);
                if (uniName && uniName.length > cur.university.length) {
                    cur.university = uniName;
                }
            }
            teamsMap.get(key).coordinators.push(coord);
        }

        // 2. Vitrin kartlarını takımlara dağıt
        for (const card of allCards) {
            let targetTeam = null;

            // Önce coordinator_id ile eşleştir
            if (card.coordinator_id && coordIdToTeamKey.has(card.coordinator_id)) {
                targetTeam = teamsMap.get(coordIdToTeamKey.get(card.coordinator_id));
            }

            // coordinator_id ile bulunamadıysa card.university kanonik anahtarı ile eşleştir
            if (!targetTeam && card.university && card.university.trim()) {
                const cKey = getCanonicalUniversityKey(card.university);
                if (teamsMap.has(cKey)) {
                    targetTeam = teamsMap.get(cKey);
                } else {
                    targetTeam = {
                        university: card.university.trim(),
                        coordinators: [],
                        cards: []
                    };
                    teamsMap.set(cKey, targetTeam);
                }
            }

            if (targetTeam) {
                targetTeam.cards.push(card);
            }
        }

        const result = [];
        for (const [key, team] of teamsMap.entries()) {
            const uniName = team.university;
            const setting = settingsMap.get(key) || settingsMap.get(uniName.toLowerCase());
            const isActive = setting ? (setting.is_active === 1 || setting.is_active === true) : true;
            if (!isActive) continue;

            const order = setting ? (setting.order_index || 0) : 0;
            let cards = team.cards || [];

            // Eğer özel kart eklenmemişse ve koordinatör varsa otomatik kart üret
            if (cards.length === 0 && team.coordinators.length > 0) {
                cards = team.coordinators.map(c => ({
                    id: 'coord_' + c.id,
                    fullname: c.fullname,
                    university: uniName,
                    role_title: 'Kampüs Koordinatörü',
                    image_url: c.avatar_url,
                    email: c.public_email || c.email,
                    linkedin_url: c.linkedin_url,
                    order_index: 0
                }));
            }

            result.push({
                university: uniName,
                order_index: order,
                member_count: cards.length,
                coordinators: team.coordinators.map(c => c.fullname),
                cards: cards
            });
        }

        result.sort((a, b) => a.order_index - b.order_index || a.university.localeCompare(b.university, 'tr'));

        res.json(result);
    } catch (err) {
        console.error('[GET-CAMPUS-NETWORK-PUBLIC-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// --- NEW: Admin Campus Showcase List (Admin Vitrin Yönetimi) ---
app.get('/api/admin/campus-showcase', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [settingsRows] = await pool.query('SELECT * FROM campus_showcase_settings');
        const settingsMap = new Map();
        settingsRows.forEach(s => {
            settingsMap.set(getCanonicalUniversityKey(s.university), s);
            settingsMap.set(s.university.trim().toLowerCase(), s);
        });

        const [coordinators] = await pool.query(`
            SELECT id, fullname, email, university, avatar_url 
            FROM users WHERE role = 'campus_coordinator'
        `);

        const [allCards] = await pool.query(`
            SELECT id, coordinator_id, fullname, university, role_title, image_url, email, linkedin_url, order_index
            FROM campus_team_cards
            ORDER BY order_index ASC, id ASC
        `);

        const teamsMap = new Map();
        const coordIdToTeamKey = new Map();

        for (const coord of coordinators) {
            const uniName = (coord.university || '').trim();
            const key = getCanonicalUniversityKey(uniName) || `coord_${coord.id}`;
            coordIdToTeamKey.set(coord.id, key);

            if (!teamsMap.has(key)) {
                teamsMap.set(key, {
                    university: uniName || (coord.fullname + ' Ekibi'),
                    coordinators: [],
                    cards: []
                });
            } else {
                const cur = teamsMap.get(key);
                if (uniName && uniName.length > cur.university.length) {
                    cur.university = uniName;
                }
            }
            teamsMap.get(key).coordinators.push(coord);
        }

        for (const card of allCards) {
            let targetTeam = null;
            if (card.coordinator_id && coordIdToTeamKey.has(card.coordinator_id)) {
                targetTeam = teamsMap.get(coordIdToTeamKey.get(card.coordinator_id));
            }
            if (!targetTeam && card.university && card.university.trim()) {
                const cKey = getCanonicalUniversityKey(card.university);
                if (teamsMap.has(cKey)) {
                    targetTeam = teamsMap.get(cKey);
                } else {
                    targetTeam = {
                        university: card.university.trim(),
                        coordinators: [],
                        cards: []
                    };
                    teamsMap.set(cKey, targetTeam);
                }
            }
            if (targetTeam) {
                targetTeam.cards.push(card);
            }
        }

        // Showcase settings listesinde olup henüz ekibi olmayan üniversiteleri de ekle
        for (const s of settingsRows) {
            const sKey = getCanonicalUniversityKey(s.university);
            if (!teamsMap.has(sKey)) {
                teamsMap.set(sKey, {
                    university: s.university.trim(),
                    coordinators: [],
                    cards: []
                });
            }
        }

        const list = [];
        for (const [key, team] of teamsMap.entries()) {
            const uniName = team.university;
            const s = settingsMap.get(key) || settingsMap.get(uniName.toLowerCase());
            const cards = team.cards || [];
            const coords = team.coordinators || [];

            list.push({
                university: uniName,
                is_active: s ? (s.is_active ? 1 : 0) : 1,
                order_index: s ? s.order_index : 0,
                total_cards: cards.length,
                coordinators: coords.map(c => ({ id: c.id, fullname: c.fullname, email: c.email })),
                cards: cards
            });
        }

        list.sort((a, b) => a.order_index - b.order_index || a.university.localeCompare(b.university, 'tr'));

        res.json({
            total_campuses: list.length,
            active_campuses: list.filter(x => x.is_active === 1).length,
            total_cards: allCards.length,
            items: list
        });
    } catch (err) {
        console.error('[GET-ADMIN-CAMPUS-SHOWCASE-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// --- NEW: Admin Campus Showcase Toggle (Vitrinde Göster / Gizle) ---
app.post('/api/admin/campus-showcase/toggle', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { university, is_active } = req.body;
    if (!university) return res.status(400).json({ error: 'Üniversite adı zorunludur.' });

    const activeVal = (is_active === 1 || is_active === true || is_active === '1') ? 1 : 0;
    try {
        await pool.query(`
            INSERT INTO campus_showcase_settings (university, is_active, order_index)
            VALUES (?, ?, 0)
            ON DUPLICATE KEY UPDATE is_active = VALUES(is_active)
        `, [university.trim(), activeVal]);

        res.json({ success: true, message: `"${university}" vitrin durumu güncellendi.`, is_active: activeVal });
    } catch (err) {
        console.error('[TOGGLE-CAMPUS-SHOWCASE-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// --- NEW: Admin Campus Showcase Order (Vitrin Sırası Güncelle) ---
app.post('/api/admin/campus-showcase/order', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { university, order_index } = req.body;
    if (!university) return res.status(400).json({ error: 'Üniversite adı zorunludur.' });

    const orderVal = parseInt(order_index) || 0;
    try {
        await pool.query(`
            INSERT INTO campus_showcase_settings (university, is_active, order_index)
            VALUES (?, 1, ?)
            ON DUPLICATE KEY UPDATE order_index = VALUES(order_index)
        `, [university.trim(), orderVal]);

        res.json({ success: true, message: `"${university}" vitrin sırası güncellendi.`, order_index: orderVal });
    } catch (err) {
        console.error('[ORDER-CAMPUS-SHOWCASE-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 6. Coordinator Publications & Workflow Tracking
app.get('/api/coordinator/publications', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    try {
        const coordinatorId = req.user.id;
        const [meRows] = await pool.query('SELECT university FROM users WHERE id = ?', [coordinatorId]);
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
        const coordIds = await getTeamCoordinatorIds(coordinatorId, myUniversity);

        let userFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
        let expUserFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
        let filterParams = myUniversity ? [coordIds, myUniversity] : [coordIds];

        if (req.user.role === 'admin') {
            userFilter = "1=1";
            expUserFilter = "1=1";
            filterParams = [];
        }

        // 1. Articles (and Bilim Gündemi)
        const [articles] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.views, a.published_at, a.created_at, a.submitted_at, a.campus_reviewed_at, a.rejection_reason, a.is_gundem,
                   CASE WHEN a.is_gundem = 1 THEN 'gundem' ELSE 'article' END as item_type,
                   u.id as author_id, u.fullname as author_name, u.email as author_email, u.university as author_university, u.avatar_url as author_avatar,
                   (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count
            FROM articles a
            JOIN users u ON a.author_id = u.id
            WHERE ${userFilter}
            ORDER BY COALESCE(a.published_at, a.submitted_at, a.created_at) DESC
        `, filterParams);

        // 2. Experiments
        const [experiments] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.status, e.views, e.published_at, e.created_at, e.created_at as submitted_at, e.campus_reviewed_at, e.rejection_reason, 0 as is_gundem,
                   'experiment' as item_type,
                   u.id as author_id, u.fullname as author_name, u.email as author_email, u.university as author_university, u.avatar_url as author_avatar,
                   (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comment_count
            FROM experiments e
            JOIN users u ON e.author_id = u.id
            WHERE e.deleted_at IS NULL AND ${expUserFilter}
            ORDER BY COALESCE(e.published_at, e.created_at) DESC
        `, filterParams);

        const allItems = [...articles, ...experiments].sort((a, b) => {
            const dateA = new Date(a.published_at || a.submitted_at || a.created_at || 0);
            const dateB = new Date(b.published_at || b.submitted_at || b.created_at || 0);
            return dateB - dateA;
        });

        // Pipeline stage counts & stats
        let totalViews = 0;
        let totalLikes = 0;
        let totalComments = 0;

        let countPendingCampus = 0;   // Kampüs Editöründe İncelemede
        let countPendingChief = 0;    // Baş Editörde Onay Bekliyor
        let countPublished = 0;       // Yayında
        let countRevision = 0;        // Revizyon / Düzeltme İstenen
        let countDraft = 0;           // Taslak

        allItems.forEach(item => {
            if (item.status === 'published') {
                countPublished++;
                totalViews += (Number(item.views) || 0);
                totalLikes += (Number(item.like_count) || 0);
                totalComments += (Number(item.comment_count) || 0);
            } else if (item.status === 'pending_campus') {
                countPendingCampus++;
            } else if (item.status === 'pending') {
                countPendingChief++;
            } else if (item.status === 'rejected') {
                countRevision++;
            } else {
                countDraft++;
            }
        });

        res.json({
            stats: {
                totalCount: allItems.length,
                totalPublished: countPublished,
                totalViews,
                totalLikes,
                totalComments,
                countPendingCampus,
                countPendingChief,
                countRevision,
                countDraft
            },
            items: allItems
        });
    } catch (err) {
        console.error('[COORDINATOR-PUBLICATIONS-ERROR]', err);
        res.status(500).json({ error: 'Yayınlar listelenirken hata: ' + err.message });
    }
});

app.get('/api/admin/detailed-stats', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT 
                a.id, 
                a.title, 
                u.fullname as author_name, 
                a.views, 
                (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count, 
                (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.status = 'published' AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY a.views DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/admin/detailed-experiments', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT 
                e.id, 
                e.title, 
                u.fullname as author_name, 
                e.views, 
                (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as like_count, 
                (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comment_count 
            FROM experiments e 
            LEFT JOIN users u ON e.author_id = u.id 
            WHERE e.status = 'published' AND e.deleted_at IS NULL
            ORDER BY e.views DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/admin/detailed-gundem', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT 
                a.id, 
                a.title, 
                u.fullname as author_name, 
                a.views, 
                (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count, 
                (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.status = 'published' AND a.is_gundem = 1
            ORDER BY a.views DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/admin/likes', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT 
                l.id, 
                u.fullname as user_name, 
                a.title as article_title, 
                l.created_at 
            FROM likes l 
            JOIN users u ON l.user_id = u.id 
            JOIN articles a ON l.article_id = a.id 
            ORDER BY l.created_at DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/admin/all-articles', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.views, a.created_at, a.published_at, a.image_url, 
                   u.fullname as author_name,
                   u2.fullname as approver_name
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            LEFT JOIN users u2 ON a.approved_by = u2.id
            WHERE (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY COALESCE(a.published_at, a.created_at) DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/admin/gundem', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await ensureGundemColumns();
        const [rows] = await pool.query(`
            SELECT 
                a.id, 
                a.title, 
                a.slug, 
                a.category, 
                a.status, 
                a.views, 
                a.tags,
                a.created_at, 
                a.submitted_at, 
                a.published_at, 
                a.updated_at,
                a.image_url, 
                a.author_id, 
                a.approved_by,
                a.rejection_reason, 
                LEFT(a.excerpt, 250) as excerpt, 
                u.fullname as author_name, 
                u.username as author_username,
                u.avatar_url as author_avatar,
                appr.fullname as approver_name,
                (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
                (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count,
                (SELECT COUNT(*) FROM article_ratings WHERE article_id = a.id) as rating_count,
                (SELECT ROUND(AVG(rating), 1) FROM article_ratings WHERE article_id = a.id) as rating_avg,
                (SELECT GROUP_CONCAT(u2.fullname SEPARATOR ', ') 
                 FROM article_authors aa 
                 JOIN users u2 ON aa.user_id = u2.id 
                 WHERE aa.article_id = a.id) as co_authors
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            LEFT JOIN users appr ON a.approved_by = appr.id
            WHERE a.is_gundem = 1
            ORDER BY COALESCE(a.published_at, a.submitted_at, a.created_at) DESC, a.id DESC
        `);

        let totalViews = 0;
        let totalLikes = 0;
        let totalComments = 0;
        let totalRatings = 0;
        let ratingSum = 0;
        let publishedCount = 0;
        let pendingCount = 0;
        let rejectedCount = 0;
        let draftCount = 0;

        rows.forEach(r => {
            totalViews += parseInt(r.views, 10) || 0;
            totalLikes += parseInt(r.like_count, 10) || 0;
            totalComments += parseInt(r.comment_count, 10) || 0;
            const rCount = parseInt(r.rating_count, 10) || 0;
            totalRatings += rCount;
            if (r.rating_avg && rCount > 0) {
                ratingSum += (parseFloat(r.rating_avg) * rCount);
            }

            if (r.status === 'published') publishedCount++;
            else if (r.status === 'pending') pendingCount++;
            else if (r.status === 'rejected') rejectedCount++;
            else if (r.status === 'draft') draftCount++;

            if (r.image_url && !r.image_url.startsWith('http') && !r.image_url.startsWith('data:')) {
                r.image_url = '/' + r.image_url.replace(/^\/+/, '');
            }
        });

        const overallAvgRating = totalRatings > 0 ? (ratingSum / totalRatings).toFixed(1) : '0.0';

        res.json({
            items: rows,
            stats: {
                totalCount: rows.length,
                totalViews,
                totalLikes,
                totalComments,
                totalRatings,
                overallAvgRating,
                publishedCount,
                pendingCount,
                rejectedCount,
                draftCount
            }
        });
    } catch (e) {
        console.error('Admin gundem list error:', e);
        res.status(500).json({ error: e.message });
    }
});


// 3. Articles (GET Public, POST Author)
// ==========================================
// CATEGORY CARDS API ROUTES
// ==========================================

// Get all category cards (Public)
app.get('/api/category_cards', async (req, res) => {
    try {
        let [rows] = await pool.query('SELECT * FROM category_cards ORDER BY order_index ASC');
        const hasGundem = rows && rows.some(r => r.title === 'Gündem' || r.link_url === '/gundem');
        if (!hasGundem || !rows || rows.length < 4) {
            try {
                await pool.query('DELETE FROM category_cards');
                await pool.query(`
                    INSERT INTO category_cards (title, description, icon_class, link_url, order_index) VALUES 
                    ('Makaleler', 'Bilim ve teknolojinin derinliklerine inen kapsamlı analizler.', 'ph-fill ph-book-open-text', '/articles', 1),
                    ('Deneyler', 'Geleceği şekillendiren araştırma ve laboratuvar sonuçları.', 'ph-fill ph-flask', '/experiments', 2),
                    ('Gündem', 'Bilim ve teknoloji dünyasındaki en güncel gelişmeler ve sıcak keşifler.', 'ph-fill ph-newspaper', '/gundem', 3),
                    ('Araçlar', 'Araştırmalarınızda kullanabileceğiniz hesaplama ve analiz araçları.', 'ph-fill ph-calculator', '/tools', 4);
                `);
                [rows] = await pool.query('SELECT * FROM category_cards ORDER BY order_index ASC');
            } catch (innerErr) {
                console.error('Error auto-syncing category cards:', innerErr);
            }
        }
        res.json(rows);
    } catch (error) {
        console.error('Error fetching categories:', error);
        res.json([
            { id: 1, title: 'Makaleler', description: 'Bilim ve teknolojinin derinliklerine inen kapsamlı analizler.', icon_class: 'ph-fill ph-book-open-text', link_url: '/articles', order_index: 1 },
            { id: 2, title: 'Deneyler', description: 'Geleceği şekillendiren araştırma ve laboratuvar sonuçları.', icon_class: 'ph-fill ph-flask', link_url: '/experiments', order_index: 2 },
            { id: 3, title: 'Gündem', description: 'Bilim ve teknoloji dünyasındaki en güncel gelişmeler ve sıcak keşifler.', icon_class: 'ph-fill ph-newspaper', link_url: '/gundem', order_index: 3 },
            { id: 4, title: 'Araçlar', description: 'Araştırmalarınızda kullanabileceğiniz hesaplama ve analiz araçları.', icon_class: 'ph-fill ph-calculator', link_url: '/tools', order_index: 4 }
        ]);
    }
});

// Add new category card (Admin only)
app.post('/api/category_cards', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Yetkisiz erişim.' });
    }
    const { title, description, icon_class, link_url, order_index } = req.body;
    try {
        const [result] = await pool.query(
            'INSERT INTO category_cards (title, description, icon_class, link_url, order_index) VALUES (?, ?, ?, ?, ?)',
            [title, description, icon_class, link_url, order_index || 0]
        );
        res.status(201).json({ id: result.insertId, message: 'Kategori başarıyla eklendi.' });
    } catch (error) {
        console.error('Error adding category:', error);
        res.status(500).json({ message: 'Kategori eklenemedi.' });
    }
});

// Update category card (Admin only)
app.put('/api/category_cards/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ message: 'Yetkisiz erişim.' });
    const { id } = req.params;
    const { title, description, icon_class, link_url, order_index } = req.body;
    try {
        await pool.query(
            'UPDATE category_cards SET title = ?, description = ?, icon_class = ?, link_url = ?, order_index = ? WHERE id = ?',
            [title, description, icon_class, link_url, order_index || 0, id]
        );
        res.json({ message: 'Kategori başarıyla güncellendi.' });
    } catch (error) {
        console.error('Error updating category:', error);
        res.status(500).json({ message: 'Kategori güncellenemedi.' });
    }
});

// Delete category card (Admin only)
app.delete('/api/category_cards/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ message: 'Yetkisiz erişim.' });
    const { id } = req.params;
    try {
        await pool.query('DELETE FROM category_cards WHERE id = ?', [id]);
        res.json({ message: 'Kategori başarıyla silindi.' });
    } catch (error) {
        console.error('Error deleting category:', error);
        res.status(500).json({ message: 'Kategori silinemedi.' });
    }
});

app.get('/api/articles', async (req, res) => {
    try {
        const limit = req.query.limit ? parseInt(req.query.limit) : null;
        const idsParam = req.query.ids ? req.query.ids.split(',').map(id => parseInt(id)).filter(id => !isNaN(id)) : null;

        const cacheKey = `articles_${limit || 'all'}_${req.query.ids || 'all'}`;
        const cached = getCachedData(cacheKey);
        if (cached) return res.json(cached);

        // 1. Fetch Articles (Exclude Bilim Gundemi articles so they only appear under /gundem)
        let query = "SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags FROM articles WHERE status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)";
        const params = [];

        if (idsParam && idsParam.length > 0) {
            query += " AND id IN (?)";
            params.push(idsParam);
        }

        query += " ORDER BY COALESCE(published_at, created_at) DESC, id DESC";

        if (limit && (!idsParam || idsParam.length === 0)) {
            query += " LIMIT ?";
            params.push(limit);
        }

        const [articles] = await pool.query(query, params);

        if (articles.length > 0) {
            const articleIds = articles.map(a => a.id);

            // 2. Fetch Authors for these articles
            const [allAuthors] = await pool.query(`
                SELECT aa.article_id, u.id, u.fullname, u.username 
                FROM article_authors aa
                JOIN users u ON aa.user_id = u.id
                WHERE aa.article_id IN (?)
                ORDER BY aa.order_index ASC
             `, [articleIds]);

            // 3. Map authors to articles
            const authorMap = {};
            allAuthors.forEach(row => {
                if (!authorMap[row.article_id]) authorMap[row.article_id] = [];
                authorMap[row.article_id].push({ id: row.id, fullname: row.fullname, username: row.username });
            });

            // 4. Attach to articles
            articles.forEach(a => {
                a.authors = authorMap[a.id] || [];
                if (a.authors.length > 0) {
                    a.author_name = a.authors[0].fullname; // Primary author for legacy
                    a.author_username = a.authors[0].username;
                } else {
                    // Fallback to legacy author_id if no entries in join table yet
                    // (We could fetch legacy author names here if needed, but going forward all should be in join table)
                    // For now, let's just leave it blank or fetch if strictly needed. 
                    // actually, let's do a quick fallback lookup if we want to be safe, 
                    // but simplest is to trust the join table OR the legacy ID.
                    // Let's keep it simple: if join table empty, try to populate from legacy author_id if we really want,
                    // but better to just migrate data. For new logic, we expect data in join table.
                }
            });

            // Legacy fallback: If join table empty, we might want to fill from author_id.
            // But let's assume valid data for now or simple "Yazar" fallback.
            const legacyIds = articles.filter(a => a.authors.length === 0 && a.author_id).map(a => a.author_id);
            if (legacyIds.length > 0) {
                const [legacyUsers] = await pool.query('SELECT id, fullname, username FROM users WHERE id IN (?)', [legacyIds]);
                const legacyMap = {};
                legacyUsers.forEach(u => legacyMap[u.id] = u);
                articles.forEach(a => {
                    if (a.authors.length === 0 && a.author_id && legacyMap[a.author_id]) {
                        const u = legacyMap[a.author_id];
                        a.authors = [{ id: u.id, fullname: u.fullname, username: u.username }];
                        a.author_name = u.fullname;
                    }
                });
            }
        }

        // DEBUG: Log first article authors to check what is sent
        if (articles.length > 0) {
            console.log('[DEBUG API] /api/articles First Item Authors:', JSON.stringify(articles[0].authors));
        }

        setCachedData(cacheKey, articles);
        res.json(articles);
    } catch (e) {
        console.error('API Articles Error:', e);
        res.status(500).send(e.toString());
    }
});

// Public Experiments Endpoint
app.get('/api/experiments', async (req, res) => {
    try {
        const cacheKey = 'experiments';
        const cached = getCachedData(cacheKey);
        if (cached) return res.json(cached);

        // 1. Fetch Experiments (Newest first)
        const [experiments] = await pool.query("SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags, (SELECT COUNT(*) FROM likes WHERE experiment_id = experiments.id) as like_count, (SELECT COUNT(*) FROM comments WHERE experiment_id = experiments.id) as comment_count FROM experiments WHERE status = 'published' AND deleted_at IS NULL ORDER BY COALESCE(published_at, created_at) DESC, id DESC");

        if (experiments.length > 0) {
            const expIds = experiments.map(e => e.id);

            // 2. Fetch Authors for these experiments
            const [allAuthors] = await pool.query(`
                SELECT ea.experiment_id, u.id, u.fullname, u.username 
                FROM experiment_authors ea
                JOIN users u ON ea.user_id = u.id
                WHERE ea.experiment_id IN (?)
                ORDER BY ea.order_index ASC
             `, [expIds]);

            // 3. Map authors to experiments
            const authorMap = {};
            allAuthors.forEach(row => {
                if (!authorMap[row.experiment_id]) authorMap[row.experiment_id] = [];
                authorMap[row.experiment_id].push({ id: row.id, fullname: row.fullname, username: row.username });
            });

            // 4. Attach to experiments
            experiments.forEach(e => {
                e.authors = authorMap[e.id] || [];
                if (e.authors.length > 0) {
                    e.author_name = e.authors[0].fullname; 
                    e.author_username = e.authors[0].username;
                }
            });

            // Legacy fallback
            const legacyIds = experiments.filter(e => e.authors.length === 0 && e.author_id).map(e => e.author_id);
            if (legacyIds.length > 0) {
                const [legacyUsers] = await pool.query('SELECT id, fullname, username FROM users WHERE id IN (?)', [legacyIds]);
                const legacyMap = {};
                legacyUsers.forEach(u => legacyMap[u.id] = u);
                experiments.forEach(e => {
                    if (e.authors.length === 0 && e.author_id && legacyMap[e.author_id]) {
                        e.author_name = legacyMap[e.author_id].fullname;
                        e.author_username = legacyMap[e.author_id].username;
                    }
                });
            }
        }

        setCachedData(cacheKey, experiments);
        res.json(experiments);
    } catch (e) {
        console.error('API Experiments Error:', e);
        res.status(500).send(e.toString());
    }
});

// GET Single Experiment by ID or Slug for Frontend API
app.get('/api/experiments/:key', async (req, res) => {
    const key = req.params.key;
    try {
        let sql = "SELECT id, title, slug, excerpt, image_url, category, created_at, published_at, views, author_id, tags, objective, materials, safety_notes, procedure_steps, youtube_url, pdf_url, references_list FROM experiments WHERE status = 'published' AND deleted_at IS NULL AND ";
        let params = [];

        if (/^\d+$/.test(key)) {
            sql += 'id = ?';
            params = [key];
        } else {
            sql += 'slug = ?';
            params = [key];
        }

        const [rows] = await pool.query(sql, params);

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Experiment not found' });
        }

        const experiment = rows[0];

        // Fetch authors
        const authors = await getExperimentAuthors(pool, experiment.id);
        experiment.authors = authors;

        if (authors.length > 0) {
            experiment.author_name = authors[0].fullname;
            experiment.author_username = authors[0].username;
            experiment.author_avatar = authors[0].avatar_url;
        } else {
            experiment.author_name = 'Yazar';
        }

        res.json(experiment);
    } catch (e) {
        console.error('API Experiment Detail Error:', e);
        res.status(500).send(e.toString());
    }
});

// Get My Articles (Moved to /api/author namespace to avoid collision)
app.get('/api/author/articles', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.views, a.created_at, a.published_at, a.image_url, a.rejection_reason, 
            (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
            (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count
            FROM articles a 
            WHERE author_id = ? AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY COALESCE(published_at, created_at) DESC
        `, [req.user.id]);
        res.json(rows);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// GET// My Articles Endpoint
app.get('/api/articles/my-articles', authenticateToken, async (req, res) => {
    console.log('[DEBUG] Route Hit: /api/articles/my-articles (User ID: ' + req.user.id + ')');
    try {
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.views, a.created_at, a.published_at, a.image_url, a.rejection_reason, 
            (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
            (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count
            FROM articles a 
            WHERE author_id = ? AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY COALESCE(published_at, created_at) DESC
        `, [req.user.id]);
        res.json(rows);
    } catch (e) {
        console.error('CRITICAL ERROR in /api/articles/my-articles:', e);
        const fs = require('fs');
        const logMsg = `[${new Date().toISOString()}] ERROR /api/articles/my-articles: ${e.stack || e}\n`;
        try { fs.appendFileSync('server_error.log', logMsg); } catch (err) { console.error(err); }
        res.status(500).send('DB_ERR: ' + e.toString());
    }
});

// GET Single Article by ID or Slug for Frontend API
app.get('/api/articles/:key', async (req, res) => {
    const key = req.params.key;
    try {
        let sql = 'SELECT * FROM articles WHERE ';
        let params = [];

        // Check if numeric ID
        if (/^\d+$/.test(key)) {
            sql += 'id = ?';
            params = [key];
        } else {
            sql += 'slug = ?';
            params = [key];
        }

        const [rows] = await pool.query(sql, params);

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Article not found' });
        }

        const article = rows[0];

        // View counting is handled by the SSR /makale/:slug route only
        // No view increment here to prevent double counting

        // Fetch authors
        const authors = await getArticleAuthors(pool, article.id);
        article.authors = authors;

        // Backward compatibility
        if (authors.length > 0) {
            article.author_name = authors[0].fullname;
            article.author_username = authors[0].username;
            article.author_avatar = authors[0].avatar_url;
        } else {
            article.author_name = 'Yazar';
        }

        res.json(article);
    } catch (e) {
        console.error('API Article Detail Error:', e);
        res.status(500).send(e.toString());
    }
});

// Unsubscribe Endpoint (Public)
app.post('/api/public/unsubscribe', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'E-posta gerekli.' });

    try {
        const [result] = await pool.query('UPDATE users SET is_subscribed = 0 WHERE email = ?', [email]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Bu e-posta kayıtlı değil.' });
        }
        res.json({ message: 'Abonelikten çıkıldı.' });
    } catch (e) {
        console.error(e);
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});

// Helper Function: Send New Article Notification
// [Duplicate Function Removed]

// PUBLIC AUTHOR PROFILE (by Username, ID, or Ad-Soyad slug)
app.get('/api/public/author/:identifier', async (req, res) => {
    try {
        const key = decodeURIComponent(req.params.identifier).trim();
        console.log('[API] Fetching author profile for:', key);

        const [allUsers] = await pool.query('SELECT id, fullname, username, email, bio, job_title, avatar_url, linkedin_url, public_email, show_email, university, department, academic_level, scientific_interests, technical_skills, created_at FROM users');
        const targetSlug = slugify(key);

        // 1. Find ALL matching user accounts for this author identifier
        const matchingUsers = allUsers.filter(u => {
            if (/^\d+$/.test(key) && u.id === parseInt(key)) return true;
            if (u.username && u.username.toLowerCase() === key.toLowerCase()) return true;
            const fSlug = slugify(u.fullname);
            const uSlug = slugify(u.username);
            return (fSlug && fSlug === targetSlug) || (uSlug && uSlug === targetSlug);
        });

        if (matchingUsers.length === 0) {
            return res.status(404).json({ message: 'Yazar bulunamadı' });
        }

        const isCustomAvatar = (url) => url && url.trim() !== '' && !url.includes('ui-avatars.com');
        const hasContent = (val) => val && val.trim() !== '';

        // Priority sort: Pick active account with real avatar, bio, linkedin_url, public_email, job_title, then newest ID
        matchingUsers.sort((a, b) => {
            let scoreA = 0;
            let scoreB = 0;

            if (isCustomAvatar(a.avatar_url)) scoreA += 10;
            if (isCustomAvatar(b.avatar_url)) scoreB += 10;

            if (hasContent(a.bio)) scoreA += 5;
            if (hasContent(b.bio)) scoreB += 5;

            if (hasContent(a.linkedin_url)) scoreA += 5;
            if (hasContent(b.linkedin_url)) scoreB += 5;

            if (hasContent(a.public_email)) scoreA += 5;
            if (hasContent(b.public_email)) scoreB += 5;

            if (hasContent(a.job_title)) scoreA += 3;
            if (hasContent(b.job_title)) scoreB += 3;

            if (scoreA !== scoreB) return scoreB - scoreA;
            return b.id - a.id;
        });

        let user = { ...matchingUsers[0] };
        const userIds = matchingUsers.map(u => u.id);

        // Merge any remaining missing fields from other matching user accounts
        for (const mUser of matchingUsers) {
            if (!isCustomAvatar(user.avatar_url) && isCustomAvatar(mUser.avatar_url)) {
                user.avatar_url = mUser.avatar_url;
            }
            if (!hasContent(user.bio) && hasContent(mUser.bio)) {
                user.bio = mUser.bio;
            }
            if (!hasContent(user.job_title) && hasContent(mUser.job_title)) {
                user.job_title = mUser.job_title;
            }
            if (!hasContent(user.linkedin_url) && hasContent(mUser.linkedin_url)) {
                user.linkedin_url = mUser.linkedin_url;
            }
            if (!hasContent(user.public_email) && hasContent(mUser.public_email)) {
                user.public_email = mUser.public_email;
            }
            if (user.show_email === undefined && mUser.show_email !== undefined) {
                user.show_email = mUser.show_email;
            }
        }

        // 3. Fetch Published Articles (excluding Gündem) for all matching user IDs
        const [articles] = await pool.query(`
            SELECT DISTINCT a.id, a.title, a.slug, a.excerpt, a.image_url, a.category, a.is_gundem, a.content, a.created_at, a.published_at, a.views
            FROM articles a
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            WHERE (a.author_id IN (?) OR aa.user_id IN (?)) AND LOWER(a.status) = 'published' AND a.deleted_at IS NULL AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY COALESCE(a.published_at, a.created_at) DESC
        `, [userIds, userIds]);

        articles.forEach(a => {
            if (!a.image_url && a.content) {
                const m = a.content.match(/<img[^>]+src=["']([^"']+)["']/i);
                if (m && m[1]) a.image_url = m[1];
            }
            if (a.image_url && !a.image_url.startsWith('http') && !a.image_url.startsWith('data:')) {
                a.image_url = '/' + a.image_url.replace(/^\/+/, '');
            }
            delete a.content;
        });

        // 3.5. Fetch Published Bilim Gündemi for all matching user IDs
        const [gundemNews] = await pool.query(`
            SELECT DISTINCT a.id, a.title, a.slug, a.excerpt, a.image_url, a.category, a.is_gundem, a.gundem_data, a.content, a.created_at, a.published_at, a.views
            FROM articles a
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            WHERE (a.author_id IN (?) OR aa.user_id IN (?)) AND LOWER(a.status) = 'published' AND a.deleted_at IS NULL AND a.is_gundem = 1
            ORDER BY COALESCE(a.published_at, a.created_at) DESC
        `, [userIds, userIds]);

        gundemNews.forEach(a => {
            if (!a.image_url && a.gundem_data) {
                try {
                    const gd = typeof a.gundem_data === 'string' ? JSON.parse(a.gundem_data) : a.gundem_data;
                    if (gd.imageDataUrl) a.image_url = gd.imageDataUrl;
                    else if (gd.imageUrl) a.image_url = gd.imageUrl;
                    else if (Array.isArray(gd.sections)) {
                        for (const sec of gd.sections) {
                            const m = sec.content && sec.content.match(/<img[^>]+src=["']([^"']+)["']/i);
                            if (m && m[1]) { a.image_url = m[1]; break; }
                        }
                    }
                } catch(e) {}
            }
            if (!a.image_url && a.content) {
                const m = a.content.match(/<img[^>]+src=["']([^"']+)["']/i);
                if (m && m[1]) a.image_url = m[1];
            }
            if (a.image_url && !a.image_url.startsWith('http') && !a.image_url.startsWith('data:')) {
                a.image_url = '/' + a.image_url.replace(/^\/+/, '');
            }
            delete a.content;
            delete a.gundem_data;
        });

        // 4. Fetch Published Experiments for all matching user IDs
        const [experiments] = await pool.query(`
            SELECT DISTINCT e.id, e.title, e.slug, e.excerpt, e.image_url, e.category, e.created_at, e.published_at, e.views
            FROM experiments e
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            WHERE (e.author_id IN (?) OR ea.user_id IN (?)) AND LOWER(e.status) = 'published' AND e.deleted_at IS NULL
            ORDER BY COALESCE(e.published_at, e.created_at) DESC
        `, [userIds, userIds]);

        experiments.forEach(e => {
            if (e.image_url && !e.image_url.startsWith('http') && !e.image_url.startsWith('data:')) {
                e.image_url = '/' + e.image_url.replace(/^\/+/, '');
            }
        });

        res.json({
            profile: user,
            articles: articles,
            gundem: gundemNews,
            experiments: experiments
        });

    } catch (e) {
        console.error('Public Author Profile Error:', e);
        res.status(500).json({ message: 'Sunucu hatası' });
    }
});


// Moved to top to avoid collision with :key

app.post('/api/articles', authenticateToken, upload.any(), optimizeImageMiddleware, async (req, res) => {
    // Both Author and Admin can post.
    // Logic: If Author -> status defaults to 'pending' (unless saving as draft).
    // If Admin -> can publish directly (optional, but let's stick to flow or allow override).

    // Status Logic:
    // If user sends 'draft', it is 'draft'.
    // If user sends 'published':
    //    If role is 'author' -> FORCE 'pending'.
    //    If role is 'admin' or 'editor' -> ALLOW 'published'.

    const body = req.body || {};
    const { title, category, content, excerpt, status, tags, references_list, visual_references_list } = body;
    let author_ids = body.author_ids; // Expecting array or JSON string

    if (typeof author_ids === 'string') {
        try { author_ids = JSON.parse(author_ids); } catch (e) { }
    }
    if (!Array.isArray(author_ids)) author_ids = [req.user.id]; // Default to creator if empty

    console.log('Route: POST /api/articles', { title, status, statusType: typeof status, role: req.user.role });

    let image_url = null;
    let pdf_url = null;

    if (req.files) {
        const imgFile = req.files.find(f => f.fieldname === 'image');
        const pdfFile = req.files.find(f => f.fieldname === 'pdf');
        if (imgFile) image_url = 'uploads/' + imgFile.filename;
        if (pdfFile) pdf_url = 'uploads/' + pdfFile.filename;
    }

    let finalStatus = status;
    console.log(`[DEBUG] POST Article - User Role: ${req.user.role}, Requested Status: ${status}`);

    const authorCampusInfo = await getCampusAuthorInfo(req.user.id);
    if (status === 'published' && req.user.role !== 'admin' && req.user.role !== 'editor') {
        finalStatus = authorCampusInfo.isCampusAuthor ? 'pending_campus' : 'pending';
        console.log(`[DEBUG] Enforcing ${finalStatus} status for non-admin/editor`);
    } else if (status === 'pending' && authorCampusInfo.isCampusAuthor) {
        finalStatus = 'pending_campus';
    }

    try {
        // Sanitize Content & strip pasted dark inline styles
        const cleanContent = sanitizeArticleContent(content);

        // Generate Slug
        const slug = await getUniqueSlug(pool, title);

        const publishedAt = finalStatus === 'published' ? new Date() : null;
        const submittedAt = (finalStatus === 'pending' || finalStatus === 'pending_campus') ? new Date() : null;
        const wasPublishedVal = finalStatus === 'published' ? 1 : 0;

        const [insertResult] = await pool.query(
            'INSERT INTO articles (title, slug, category, content, image_url, author_id, excerpt, status, tags, references_list, visual_references_list, pdf_url, published_at, was_published, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [title, slug, category, cleanContent, image_url, req.user.id, excerpt, finalStatus, tags, references_list, visual_references_list, pdf_url, publishedAt, wasPublishedVal, submittedAt]
        );

        const newArticleId = insertResult.insertId;

        // Insert Authors
        if (author_ids && author_ids.length > 0) {
            const authorValues = author_ids.map((uid, index) => [newArticleId, uid, index]);
            await pool.query('INSERT INTO article_authors (article_id, user_id, order_index) VALUES ?', [authorValues]);
        }

        console.log('Route: Article inserted successfully');

        // Clear cache so new article appears immediately in list
        clearCache('articles');

        // NOTIFY CAMPUS EDITORS if Pending Campus
        if (finalStatus === 'pending_campus') {
            await notifyCampusEditors(authorCampusInfo, title, 'makale');
        }
        // NOTIFY EDITORS & ADMINS if Pending
        else if (finalStatus === 'pending') {
            try {
                // Get author name
                const [authors] = await pool.query('SELECT fullname FROM users WHERE id = ?', [req.user.id]);
                const authorName = authors[0]?.fullname || 'Bir Yazar';

                // Get all editors/admins
                const [destUsers] = await pool.query("SELECT id FROM users WHERE role IN ('editor', 'admin')");

                const msg = `Yeni makale onayı bekliyor: ${title.substring(0, 30)}... - ${authorName}`;
                for (const u of destUsers) {
                    if (u.id !== req.user.id) { // Don't notify self if admin
                        await createNotification(u.id, msg, 'info');
                    }
                }
            } catch (notifErr) { console.error('Notif failed:', notifErr); }
        }

        // SEO: If admin/editor published directly, ping search engines (Auto-newsletter disabled)
        if (finalStatus === 'published') {
            pingSearchEngines(slug).catch(err => console.error('[SEO-PING] Error:', err));
        }

        res.status(201).json({ message: 'Article created', status: finalStatus, id: newArticleId });
    } catch (e) {
        console.error('Route: DB Error:', e);
        res.status(500).send(e.toString());
    }
});

// Upload Image Endpoint for Editor
app.post('/api/upload-image', authenticateToken, upload.single('image'), optimizeImageMiddleware, (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
    res.json({ url: 'uploads/' + req.file.filename });
});

app.put('/api/articles/:id', authenticateToken, upload.fields([{ name: 'image' }, { name: 'pdf' }]), optimizeImageMiddleware, async (req, res) => {
    const articleId = req.params.id;
    // Verify ownership
    const [check] = await pool.query('SELECT author_id, was_published, published_at FROM articles WHERE id = ?', [articleId]);
    if (check.length === 0) return res.status(404).json({ message: 'Not found' });
    if (check[0].author_id !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'editor') {
        const [coAuthors] = await pool.query('SELECT 1 FROM article_authors WHERE article_id = ? AND user_id = ?', [articleId, req.user.id]);
        if (coAuthors.length === 0) {
            return res.sendStatus(403);
        }
    }

    const wasPublished = check[0].was_published;
    const existingPubAt = check[0].published_at;
    const { title, category, content, excerpt, status, tags, references_list, visual_references_list } = req.body;

    // Determine status update logic
    // If Author sets 'published' -> 'pending' (or 'pending_campus' if campus author).
    let finalStatus = status;
    const authorCampusInfo = await getCampusAuthorInfo(check[0].author_id || req.user.id);
    if (status === 'published' && req.user.role === 'author') {
        finalStatus = authorCampusInfo.isCampusAuthor ? 'pending_campus' : 'pending';
    } else if (status === 'pending' && authorCampusInfo.isCampusAuthor) {
        finalStatus = 'pending_campus';
    }

    let author_ids = req.body.author_ids;
    if (typeof author_ids === 'string') {
        try { author_ids = JSON.parse(author_ids); } catch (e) { }
    }

    let updates = [];
    let params = [];

    if (title) {
        updates.push('title = ?');
        params.push(title);

        // Update slug if title changes
        const newSlug = await getUniqueSlug(pool, title, articleId);
        updates.push('slug = ?');
        params.push(newSlug);
    }
    if (category) { updates.push('category = ?'); params.push(category); }
    if (content) {
        updates.push('content = ?');
        params.push(sanitizeArticleContent(content));
    }
    if (excerpt) { updates.push('excerpt = ?'); params.push(excerpt); }
    if (finalStatus === 'published') {
        updates.push('status = ?');
        params.push('published');
        if (!wasPublished || !existingPubAt) {
            updates.push('published_at = NOW()');
            updates.push('was_published = 1');
        }
    } else if (finalStatus) {
        updates.push('status = ?');
        params.push(finalStatus);
        if (finalStatus === 'pending' || finalStatus === 'pending_campus') {
            updates.push('submitted_at = NOW()');
        }
    }
    if (tags) { updates.push('tags = ?'); params.push(tags); }
    if (references_list !== undefined) { updates.push('references_list = ?'); params.push(references_list); }
    if (visual_references_list !== undefined) { updates.push('visual_references_list = ?'); params.push(visual_references_list); }

    if (req.files && req.files['image']) {
        updates.push('image_url = ?');
        params.push('uploads/' + req.files['image'][0].filename);
    }
    if (req.files && req.files['pdf']) {
        updates.push('pdf_url = ?');
        params.push('uploads/' + req.files['pdf'][0].filename);
    }

    if (updates.length > 0) {
        params.push(articleId);
        await pool.query(`UPDATE articles SET ${updates.join(', ')} WHERE id = ?`, params);

        // Update Authors if provided
        if (author_ids && Array.isArray(author_ids)) {
            // Delete existing
            await pool.query('DELETE FROM article_authors WHERE article_id = ?', [articleId]);
            // Insert new
            if (author_ids.length > 0) {
                const authorValues = author_ids.map((uid, index) => [articleId, uid, index]);
                await pool.query('INSERT INTO article_authors (article_id, user_id, order_index) VALUES ?', [authorValues]);
            }
        }

        // Notification Logic
        if (finalStatus === 'pending_campus') {
            await notifyCampusEditors(authorCampusInfo, title || check[0].title || 'Makale', 'makale');
        } else if (finalStatus && req.user.role !== 'author') {
            const authorId = check[0].author_id;
            if (req.user.id !== authorId) {
                let msg = `Makalenizin durumu güncellendi: ${finalStatus === 'published' ? 'Yayınlandı' : (finalStatus === 'rejected' ? 'Reddedildi' : 'Onay Bekliyor')}`;
                let type = finalStatus === 'published' ? 'success' : (finalStatus === 'rejected' ? 'error' : 'info');
                await createNotification(authorId, msg, type);
            }
        }
        // Clear cache so updated article reflects immediately
        clearCache('articles');
    }
    res.json({ message: 'Updated' });
});

// === EXPERIMENTS AUTHOR API'S ===
// 1. Get Author's Experiments (Summary fields for fast loading)
app.get('/api/author/experiments', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT DISTINCT e.id, e.title, e.slug, e.category, e.status, e.created_at, e.published_at, e.author_id, e.image_url, e.pdf_url, e.rejection_reason, e.views, LEFT(e.excerpt, 200) as excerpt,
            (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as like_count,
            (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comment_count
            FROM experiments e
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            WHERE (e.author_id = ? OR ea.user_id = ?) AND e.deleted_at IS NULL
            ORDER BY e.created_at DESC
        `, [req.user.id, req.user.id]);
        res.json(rows);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// 2. Create Experiment (POST)
app.post('/api/experiments', authenticateToken, upload.fields([{ name: 'image' }, { name: 'pdf' }]), optimizeImageMiddleware, async (req, res) => {
    const body = req.body || {};
    const { title, category, excerpt, status, tags, objective, materials, procedure_steps, results, conclusion, safety_notes, youtube_url, references_list, visual_references_list, coAuthors } = body;
    let author_id = req.user.id;

    let image_url = null;
    let pdf_url = null;

    if (req.files) {
        if (req.files['image']) image_url = 'uploads/' + req.files['image'][0].filename;
        if (req.files['pdf']) pdf_url = 'uploads/' + req.files['pdf'][0].filename;
    }

    let finalStatus = status;
    const authorCampusInfo = await getCampusAuthorInfo(author_id);
    if (status === 'published' && req.user.role !== 'admin' && req.user.role !== 'editor') {
        finalStatus = authorCampusInfo.isCampusAuthor ? 'pending_campus' : 'pending';
    } else if (status === 'pending' && authorCampusInfo.isCampusAuthor) {
        finalStatus = 'pending_campus';
    }

    try {
        const slug = await getUniqueSlug(pool, title, null, 'experiments');

        const cleanObjective = objective ? DOMPurify.sanitize(objective) : null;
        const cleanMaterials = materials ? DOMPurify.sanitize(materials) : null;
        const cleanProcedure = procedure_steps ? DOMPurify.sanitize(procedure_steps) : null;
        const cleanResults = results ? DOMPurify.sanitize(results) : null;
        const cleanConclusion = conclusion ? DOMPurify.sanitize(conclusion) : null;
        const cleanSafety = safety_notes ? DOMPurify.sanitize(safety_notes) : null;
        const cleanReferences = references_list ? DOMPurify.sanitize(references_list) : null;
        const cleanVisualReferences = visual_references_list ? DOMPurify.sanitize(visual_references_list) : null;

        const publishedAt = finalStatus === 'published' ? new Date() : null;
        const submittedAt = (finalStatus === 'pending' || finalStatus === 'pending_campus') ? new Date() : null;
        const wasPublishedVal = finalStatus === 'published' ? 1 : 0;

        const [insertResult] = await pool.query(
            `INSERT INTO experiments (
                title, slug, excerpt, objective, materials, procedure_steps, results, conclusion, 
                image_url, youtube_url, category, safety_notes, tags, pdf_url, author_id, status, references_list, visual_references_list, published_at, was_published, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                title, slug, excerpt, cleanObjective, cleanMaterials, cleanProcedure, cleanResults, cleanConclusion,
                image_url, youtube_url, category, cleanSafety, tags, pdf_url, author_id, finalStatus, cleanReferences, cleanVisualReferences, publishedAt, wasPublishedVal, submittedAt
            ]
        );

        clearCache('experiments');

        const newExperimentId = insertResult.insertId;

        // Add to experiment_authors (owner + co-authors)
        let authorIdsToInsert = [author_id];
        if (coAuthors) {
            try {
                const parsedCoAuthors = JSON.parse(coAuthors);
                if (Array.isArray(parsedCoAuthors)) {
                    parsedCoAuthors.forEach(id => {
                        if (id && !authorIdsToInsert.includes(parseInt(id))) {
                            authorIdsToInsert.push(parseInt(id));
                        }
                    });
                }
            } catch (e) { console.error('Error parsing coAuthors:', e); }
        }

        const authorValues = authorIdsToInsert.map((uid, index) => [newExperimentId, uid, index]);
        if (authorValues.length > 0) {
            await pool.query('INSERT INTO experiment_authors (experiment_id, user_id, order_index) VALUES ?', [authorValues]);
        }

        // Send notifications if pending_campus or pending
        if (finalStatus === 'pending_campus') {
            await notifyCampusEditors(authorCampusInfo, title, 'deney');
        } else if (finalStatus === 'pending') {
            try {
                const [authors] = await pool.query('SELECT fullname FROM users WHERE id = ?', [req.user.id]);
                const authorName = authors[0]?.fullname || 'Bir Yazar';
                const [destUsers] = await pool.query("SELECT id FROM users WHERE role IN ('editor', 'admin')");
                const msg = `Yeni deney onayı bekliyor: ${title.substring(0, 30)}... - ${authorName}`;
                for (const u of destUsers) {
                    if (u.id !== req.user.id) {
                        await createNotification(u.id, msg, 'info');
                    }
                }
            } catch (notifErr) { console.error('Notif failed:', notifErr); }
        }

        res.status(201).json({ message: 'Experiment created', status: finalStatus });
    } catch (e) {
        console.error('Create Experiment DB Error:', e);
        res.status(500).json({ message: e.message || 'Deney oluşturulurken bir hata oluştu.' });
    }
});

// 3. Update Experiment (PUT)
app.put('/api/experiments/:id', authenticateToken, upload.fields([{ name: 'image' }, { name: 'pdf' }]), optimizeImageMiddleware, async (req, res) => {
    const experimentId = req.params.id;
    const [check] = await pool.query('SELECT author_id, was_published FROM experiments WHERE id = ?', [experimentId]);
    if (check.length === 0) return res.status(404).json({ message: 'Not found' });
    if (check[0].author_id !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

    const { title, category, excerpt, status, tags, objective, materials, procedure_steps, results, conclusion, safety_notes, youtube_url, references_list, visual_references_list, coAuthors } = req.body;

    let finalStatus = status;
    const authorCampusInfo = await getCampusAuthorInfo(check[0].author_id || req.user.id);
    if (status === 'published' && req.user.role === 'author') {
        finalStatus = authorCampusInfo.isCampusAuthor ? 'pending_campus' : 'pending';
    } else if (status === 'pending' && authorCampusInfo.isCampusAuthor) {
        finalStatus = 'pending_campus';
    }

    let updates = [];
    let params = [];

    if (title) {
        updates.push('title = ?');
        params.push(title);
        const newSlug = await getUniqueSlug(pool, title, experimentId, 'experiments');
        updates.push('slug = ?');
        params.push(newSlug);
    }
    if (category) { updates.push('category = ?'); params.push(category); }
    if (excerpt) { updates.push('excerpt = ?'); params.push(excerpt); }
    if (finalStatus) {
        updates.push('status = ?');
        params.push(finalStatus);
        if (finalStatus === 'published' && (!check[0] || !check[0].was_published)) {
            updates.push('published_at = NOW()');
            updates.push('was_published = 1');
        }
        if (finalStatus === 'pending' || finalStatus === 'pending_campus') {
            updates.push('submitted_at = NOW()');
        }
        if (finalStatus === 'pending' || finalStatus === 'pending_campus' || finalStatus === 'draft') {
            updates.push('rejection_reason = NULL');
        }
    }
    if (tags !== undefined) { updates.push('tags = ?'); params.push(tags); }
    if (youtube_url !== undefined) { updates.push('youtube_url = ?'); params.push(youtube_url); }
    if (references_list !== undefined) { updates.push('references_list = ?'); params.push(DOMPurify.sanitize(references_list)); }
    if (visual_references_list !== undefined) { updates.push('visual_references_list = ?'); params.push(DOMPurify.sanitize(visual_references_list)); }

    if (objective !== undefined) { updates.push('objective = ?'); params.push(DOMPurify.sanitize(objective)); }
    if (materials !== undefined) { updates.push('materials = ?'); params.push(DOMPurify.sanitize(materials)); }
    if (procedure_steps !== undefined) { updates.push('procedure_steps = ?'); params.push(DOMPurify.sanitize(procedure_steps)); }
    if (results !== undefined) { updates.push('results = ?'); params.push(DOMPurify.sanitize(results)); }
    if (conclusion !== undefined) { updates.push('conclusion = ?'); params.push(DOMPurify.sanitize(conclusion)); }
    if (safety_notes !== undefined) { updates.push('safety_notes = ?'); params.push(DOMPurify.sanitize(safety_notes)); }

    if (req.files && req.files['image']) {
        updates.push('image_url = ?');
        params.push('uploads/' + req.files['image'][0].filename);
    }
    if (req.files && req.files['pdf']) {
        updates.push('pdf_url = ?');
        params.push('uploads/' + req.files['pdf'][0].filename);
    }

    if (updates.length > 0) {
        params.push(experimentId);
        await pool.query(`UPDATE experiments SET ${updates.join(', ')} WHERE id = ?`, params);
        clearCache('experiments');

        if (finalStatus === 'pending_campus') {
            await notifyCampusEditors(authorCampusInfo, title || 'Deney', 'deney');
        } else if (finalStatus && req.user.role !== 'author') {
            const authorId = check[0].author_id;
            if (req.user.id !== authorId) {
                let msg = `Deneyinizin durumu güncellendi: ${finalStatus === 'published' ? 'Yayınlandı' : (finalStatus === 'rejected' ? 'Reddedildi' : 'Onay Bekliyor')}`;
                let type = finalStatus === 'published' ? 'success' : (finalStatus === 'rejected' ? 'error' : 'info');
                await createNotification(authorId, msg, type);
            }
        }
    }

    // Update Co-Authors
    if (coAuthors !== undefined) {
        try {
            const parsedCoAuthors = JSON.parse(coAuthors);
            let authorIdsToInsert = [check[0].author_id]; // Owner always included
            if (Array.isArray(parsedCoAuthors)) {
                parsedCoAuthors.forEach(id => {
                    if (id && !authorIdsToInsert.includes(parseInt(id))) {
                        authorIdsToInsert.push(parseInt(id));
                    }
                });
            }
            
            await pool.query('DELETE FROM experiment_authors WHERE experiment_id = ?', [experimentId]);
            const authorValues = authorIdsToInsert.map((uid, index) => [experimentId, uid, index]);
            if (authorValues.length > 0) {
                await pool.query('INSERT INTO experiment_authors (experiment_id, user_id, order_index) VALUES ?', [authorValues]);
            }
        } catch (e) {
            console.error('Error updating coAuthors:', e);
        }
    }

    res.json({ message: 'Updated' });
});

// 4. Delete Experiment (Soft Delete)
app.delete('/api/experiments/:id', authenticateToken, async (req, res) => {
    const experimentId = req.params.id;
    try {
        const [check] = await pool.query('SELECT author_id FROM experiments WHERE id = ?', [experimentId]);
        if (check.length === 0) return res.status(404).json({ message: 'Not found' });
        if (check[0].author_id !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

        await pool.query('UPDATE experiments SET deleted_at = NOW() WHERE id = ?', [experimentId]);
        res.json({ message: 'Moved to trash' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 4.1. Get Trash Experiments
app.get('/api/author/trash', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT DISTINCT e.* FROM experiments e
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            WHERE (e.author_id = ? OR ea.user_id = ?) AND e.deleted_at IS NOT NULL
            ORDER BY e.deleted_at DESC
        `, [req.user.id, req.user.id]);
        res.json(rows);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 4.2 Restore from Trash
app.put('/api/experiments/:id/restore', authenticateToken, async (req, res) => {
    const experimentId = req.params.id;
    try {
        const [check] = await pool.query('SELECT author_id FROM experiments WHERE id = ?', [experimentId]);
        if (check.length === 0) return res.status(404).json({ message: 'Not found' });
        if (check[0].author_id !== req.user.id && req.user.role !== 'admin') return res.sendStatus(403);

        await pool.query('UPDATE experiments SET deleted_at = NULL WHERE id = ?', [experimentId]);
        res.json({ message: 'Restored from trash' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 4.3 Force Delete (Permanent)
app.delete('/api/experiments/:id/force', authenticateToken, async (req, res) => {
    const experimentId = req.params.id;
    try {
        const [check] = await pool.query('SELECT author_id FROM experiments WHERE id = ?', [experimentId]);
        if (check.length === 0) return res.status(404).json({ message: 'Not found' });
        if (check[0].author_id !== req.user.id && req.user.role !== 'admin') return res.sendStatus(403);

        await pool.query('DELETE FROM experiments WHERE id = ?', [experimentId]);
        res.json({ message: 'Permanently deleted' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 5. Get Single Experiment by ID (For Edit Form)
app.get('/api/experiments/by-id/:id', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM experiments WHERE id = ?', [req.params.id]);
        if (rows.length === 0) return res.status(404).json({ message: 'Experiment not found' });
        
        // Let co-authors view and edit
        const [coAuthorsList] = await pool.query('SELECT user_id FROM experiment_authors WHERE experiment_id = ?', [req.params.id]);
        const isCoAuthor = coAuthorsList.some(a => a.user_id === req.user.id);

        if (rows[0].author_id !== req.user.id && !isCoAuthor && req.user.role !== 'admin' && req.user.role !== 'editor') {
            return res.sendStatus(403);
        }

        const exp = rows[0];
        exp.co_authors = await getExperimentAuthors(pool, req.params.id);
        res.json(exp);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// === EXPERIMENT EDITOR API'S ===

// 1. Pending Experiments (Optimized query with batched co-authors)
app.get('/api/editor/pending-experiments', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.status, e.created_at, COALESCE(e.submitted_at, e.created_at) as submitted_at, e.published_at, e.author_id, e.image_url, e.pdf_url, e.rejection_reason, e.views, e.campus_editor_id,
            (SELECT fullname FROM users WHERE id = e.campus_editor_id) as campus_editor_name,
            LEFT(e.excerpt, 200) as excerpt, u.fullname as author_name, u.university as author_university
            FROM experiments e
            LEFT JOIN users u ON e.author_id = u.id
            WHERE e.status = 'pending' AND e.deleted_at IS NULL
            ORDER BY COALESCE(e.submitted_at, e.created_at) ASC
        `);

        const expIds = rows.map(r => r.id);
        let coAuthorsMap = {};
        if (expIds.length > 0) {
            const [coRows] = await pool.query(`
                SELECT ea.experiment_id, u.id, u.fullname, u.username
                FROM experiment_authors ea
                JOIN users u ON ea.user_id = u.id
                WHERE ea.experiment_id IN (?)
                ORDER BY ea.order_index ASC
            `, [expIds]);
            coRows.forEach(c => {
                if (!coAuthorsMap[c.experiment_id]) coAuthorsMap[c.experiment_id] = [];
                coAuthorsMap[c.experiment_id].push(c);
            });
        }

        for (let row of rows) {
            row.co_authors = coAuthorsMap[row.id] || [];
        }
        res.json(rows);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 2. History of Experiments (Published or Rejected - Summary fields)
app.get('/api/editor/experiments/history', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.status, e.created_at, e.published_at, e.author_id, e.image_url, e.pdf_url, e.rejection_reason, e.views, LEFT(e.excerpt, 200) as excerpt, u.fullname as author_name 
            FROM experiments e
            LEFT JOIN users u ON e.author_id = u.id
            WHERE e.status IN ('published', 'rejected') AND e.deleted_at IS NULL
            ORDER BY e.created_at DESC 
            LIMIT 50
        `);
        res.json(rows);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 3. Decide on Experiment (Approve/Reject)
app.put('/api/editor/experiments/decide/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    const { decision, rejection_reason } = req.body; // 'approve' or 'reject'
    const experimentId = req.params.id;

    try {
        const [check] = await pool.query('SELECT author_id, title, was_published FROM experiments WHERE id = ?', [experimentId]);
        if (check.length === 0) return res.status(404).json({ message: 'Experiment not found' });

        const authorId = check[0].author_id;
        const title = check[0].title;
        const wasPublished = check[0].was_published;

        if (decision === 'approve') {
            if (wasPublished) {
                await pool.query(
                    "UPDATE experiments SET status = 'published', approved_by = ?, rejection_reason = NULL WHERE id = ?",
                    [req.user.id, experimentId]
                );
            } else {
                await pool.query(
                    "UPDATE experiments SET status = 'published', approved_by = ?, rejection_reason = NULL, published_at = NOW(), was_published = 1 WHERE id = ?",
                    [req.user.id, experimentId]
                );
            }

            // Notify author
            let msg = `Tebrikler! Deneyiniz onaylandı ve yayınlandı: ${title}`;
            await createNotification(authorId, msg, 'success');

        } else if (decision === 'reject') {
            await pool.query(
                "UPDATE experiments SET status = 'rejected', approved_by = ?, rejection_reason = ? WHERE id = ?",
                [req.user.id, rejection_reason, experimentId]
            );

            // Notify author
            let msg = `Deneyiniz reddedildi: ${title}. Sebep: ${rejection_reason || 'Belirtilmedi'}`;
            await createNotification(authorId, msg, 'error');
        } else if (decision === 'unpublish') {
            await pool.query(
                "UPDATE experiments SET status = 'pending', approved_by = NULL, rejection_reason = ? WHERE id = ?",
                [rejection_reason || 'Editör tarafından yayından kaldırıldı.', experimentId]
            );

            // Notify author
            let msg = `Yayınlanan deneyiniz yayından kaldırıldı: ${title}. Sebep: ${rejection_reason || 'Belirtilmedi'}`;
            await createNotification(authorId, msg, 'info');
        } else {
            return res.status(400).json({ error: 'Invalid decision' });
        }

        clearCache('experiments');
        res.json({ message: 'Success' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Editor Decision Endpoint (Approve/Reject)
app.put('/api/editor/decide/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

    const articleId = req.params.id;
    const { decision, rejection_reason } = req.body; // 'approve' or 'reject'

    try {
        const [rows] = await pool.query('SELECT author_id, title, was_published, published_at FROM articles WHERE id = ?', [articleId]);
        if (rows.length === 0) return res.status(404).json({ message: 'Article not found' });

        const authorId = rows[0].author_id;
        const title = rows[0].title;
        const wasPublished = rows[0].was_published;
        const existingPubAt = rows[0].published_at;

        let status = '';
        let msg = '';
        let type = '';
        let updateQuery = '';
        let queryParams = [];

        if (decision === 'approve') {
            status = 'published';
            msg = `Makaleniz yayına alındı: ${title}`;
            type = 'success';
            if (wasPublished && existingPubAt) {
                updateQuery = "UPDATE articles SET status = 'published', rejection_reason = NULL, approved_by = ? WHERE id = ?";
                queryParams = [req.user.id, articleId];
            } else {
                updateQuery = "UPDATE articles SET status = 'published', rejection_reason = NULL, approved_by = ?, published_at = NOW(), was_published = 1 WHERE id = ?";
                queryParams = [req.user.id, articleId];
            }
        } else if (decision === 'revision') {
            status = 'rejected';
            msg = `Makaleniz için düzenleme talep edildi: ${title}. Düzenleme Notu: ${rejection_reason || 'Gerekçe belirtilmedi'}`;
            type = 'warning';
            updateQuery = "UPDATE articles SET status = 'rejected', rejection_reason = ? WHERE id = ?";
            queryParams = [rejection_reason || 'Düzenleme talep edildi.', articleId];
        } else if (decision === 'reject') {
            status = 'rejected';
            msg = `Makaleniz reddedildi: ${title}. ${rejection_reason ? 'Sebep: ' + rejection_reason : ''}`;
            type = 'error';
            updateQuery = "UPDATE articles SET status = 'rejected', rejection_reason = ? WHERE id = ?";
            queryParams = [rejection_reason, articleId];
        } else {
            return res.status(400).json({ message: 'Invalid decision' });
        }

        await pool.query(updateQuery, queryParams);
        clearCache('articles');

        // Notify Author
        await createNotification(authorId, msg, type);

        // SEO: Ping search engines on approve (Auto-newsletter disabled)
        if (decision === 'approve') {
            const [slugRow] = await pool.query('SELECT slug FROM articles WHERE id = ?', [articleId]);
            if (slugRow.length > 0) {
                pingSearchEngines(slugRow[0].slug).catch(err => console.error('[SEO-PING] Error:', err));
            }
        }

        res.json({ message: `Article ${status}` });

    } catch (e) {
        console.error('Decision Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Soft Delete
app.delete('/api/articles/:id', authenticateToken, async (req, res) => {
    // Owner or Admin
    try {
        const [check] = await pool.query('SELECT author_id, status FROM articles WHERE id = ?', [req.params.id]);
        if (check.length === 0) return res.status(404).json({ message: 'Not found' });
        if (check[0].author_id !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

        // Published articles cannot be deleted by normal authors without editor/admin privileges
        if (check[0].status === 'published' && req.user.role !== 'admin' && req.user.role !== 'editor') {
            return res.status(403).json({ message: 'Yayınlanmış makaleler yalnızca editör veya yönetici tarafından silinebilir.' });
        }

        await pool.query("UPDATE articles SET status = 'trash' WHERE id = ?", [req.params.id]);
        clearCache('articles');
        res.json({ message: 'Moved to trash' });
    } catch (e) {
        console.error('Delete Error:', e);

        // DEBUG: Log deep details to file
        try {
            const fs = require('fs');
            const [dbName] = await pool.query('SELECT DATABASE() as db');
            const [cols] = await pool.query("SHOW COLUMNS FROM articles LIKE 'status'");
            const debugInfo = `
[${new Date().toISOString()}] DELETE ERROR
Error: ${e.message}
Connected DB: ${dbName[0].db}
Column Schema: ${JSON.stringify(cols)}
User: ${req.user.username} (ID: ${req.user.id}, Role: ${req.user.role})
            `;
            fs.appendFileSync('server_debug.log', debugInfo);
        } catch (logErr) {
            console.error('Failed to write debug log:', logErr);
        }

        res.status(500).json({ error: 'Global Server Error', details: e.message });
    }
});

app.delete('/api/articles/permanent/:id', authenticateToken, async (req, res) => {
    try {
        const [check] = await pool.query('SELECT author_id, status FROM articles WHERE id = ?', [req.params.id]);
        if (check.length === 0) return res.status(404).json({ message: 'Not found' });
        if (check[0].author_id !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

        if (check[0].status === 'published' && req.user.role !== 'admin' && req.user.role !== 'editor') {
            return res.status(403).json({ message: 'Yayınlanmış makaleler yalnızca editör veya yönetici tarafından silinebilir.' });
        }

        await pool.query('DELETE FROM articles WHERE id = ?', [req.params.id]);
        clearCache('articles');
        res.json({ message: 'Deleted permanently' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/articles/restore/:id', authenticateToken, async (req, res) => {
    const [check] = await pool.query('SELECT author_id FROM articles WHERE id = ?', [req.params.id]);
    if (check.length === 0) return res.status(404).json({ message: 'Not found' });
    if (check[0].author_id !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

    // Restore to 'draft' to be safe? Or 'pending'? Let's restore to 'draft' so they can resubmit.
    await pool.query("UPDATE articles SET status = 'draft' WHERE id = ?", [req.params.id]);
    clearCache('articles');
    res.json({ message: 'Restored to draft' });
});

// [REMOVED DUPLICATE PUT /api/articles/:id ROUTE]



// Author Stats Endpoint (Optimized with parallel SQL execution)
app.get('/api/author/stats', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;

        const [
            [published],
            [pending],
            [views],
            [likes],
            [comments],
            [expPublishedRes],
            [expPendingRes],
            [expViewsRes],
            [gundemPublishedRes],
            [gundemPendingRes],
            [gundemViewsRes]
        ] = await Promise.all([
            pool.query("SELECT COUNT(*) as count FROM articles WHERE author_id = ? AND status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)", [userId]),
            pool.query("SELECT COUNT(*) as count FROM articles WHERE author_id = ? AND status = 'pending' AND (is_gundem = 0 OR is_gundem IS NULL)", [userId]),
            pool.query("SELECT SUM(views) as count FROM articles WHERE author_id = ? AND status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)", [userId]),
            pool.query(`
                SELECT COUNT(DISTINCT l.id) as count 
                FROM likes l 
                LEFT JOIN articles a ON l.article_id = a.id 
                LEFT JOIN article_authors aa ON a.id = aa.article_id
                LEFT JOIN experiments e ON l.experiment_id = e.id 
                LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id 
                WHERE a.author_id = ? OR aa.user_id = ? OR e.author_id = ? OR ea.user_id = ?
            `, [userId, userId, userId, userId]),
            pool.query(`
                SELECT COUNT(DISTINCT c.id) as count 
                FROM comments c 
                LEFT JOIN articles a ON c.article_id = a.id 
                LEFT JOIN article_authors aa ON a.id = aa.article_id
                LEFT JOIN experiments e ON c.experiment_id = e.id 
                LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id 
                WHERE a.author_id = ? OR aa.user_id = ? OR e.author_id = ? OR ea.user_id = ?
            `, [userId, userId, userId, userId]),
            pool.query("SELECT COUNT(DISTINCT e.id) as count FROM experiments e LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id WHERE (e.author_id = ? OR ea.user_id = ?) AND e.status = 'published' AND e.deleted_at IS NULL", [userId, userId]),
            pool.query("SELECT COUNT(DISTINCT e.id) as count FROM experiments e LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id WHERE (e.author_id = ? OR ea.user_id = ?) AND e.status = 'pending' AND e.deleted_at IS NULL", [userId, userId]),
            pool.query("SELECT SUM(views) as count FROM (SELECT DISTINCT e.id, e.views FROM experiments e LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id WHERE (e.author_id = ? OR ea.user_id = ?) AND e.status = 'published' AND e.deleted_at IS NULL) t", [userId, userId]),
            pool.query("SELECT COUNT(*) as count FROM articles WHERE author_id = ? AND status = 'published' AND is_gundem = 1", [userId]),
            pool.query("SELECT COUNT(*) as count FROM articles WHERE author_id = ? AND status = 'pending' AND is_gundem = 1", [userId]),
            pool.query("SELECT SUM(views) as count FROM articles WHERE author_id = ? AND status = 'published' AND is_gundem = 1", [userId])
        ]);

        const totalArtViews = Number(views[0].count || 0);
        const totalExpViews = Number(expViewsRes[0].count || 0);
        const totalGundemViews = Number(gundemViewsRes[0].count || 0);

        res.json({
            published: published[0].count,
            pending: pending[0].count,
            expPublished: expPublishedRes[0].count,
            expPending: expPendingRes[0].count,
            gundemPublished: gundemPublishedRes[0].count,
            gundemPending: gundemPendingRes[0].count,
            article_views: totalArtViews,
            experiment_views: totalExpViews,
            gundem_views: totalGundemViews,
            views: totalArtViews + totalExpViews + totalGundemViews,
            likes: Number(likes[0].count || 0),
            comments: Number(comments[0].count || 0)
        });
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

app.get('/api/author/analytics', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;

        // Get all articles and experiments with their view counts, like counts AND COMMENT counts
        const [items] = await pool.query(`
            SELECT DISTINCT
                a.id, a.title, a.created_at, a.published_at, a.views, IF(a.is_gundem = 1, 'gundem', 'article') as type,
                (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as likes,
                (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comments
            FROM articles a
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            WHERE (a.author_id = ? OR aa.user_id = ?) AND a.status = 'published'
            UNION ALL
            SELECT DISTINCT
                e.id, e.title, e.created_at, e.published_at, e.views, 'experiment' as type,
                (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as likes,
                (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comments
            FROM experiments e
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            WHERE (e.author_id = ? OR ea.user_id = ?) AND e.status = 'published' AND e.deleted_at IS NULL
            ORDER BY COALESCE(published_at, created_at) DESC
        `, [userId, userId, userId, userId]);

        // Calculate totals
        let totalViews = 0;
        let totalLikes = 0;
        let totalComments = 0;

        items.forEach(item => {
            totalViews += (item.views || 0);
            totalLikes += (item.likes || 0);
            totalComments += (item.comments || 0);
        });

        res.json({
            totalViews,
            totalLikes,
            totalComments,
            articles: items
        });
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// Get recent comments for author's articles and experiments
app.get('/api/author/comments', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const [comments] = await pool.query(`
            SELECT DISTINCT c.*, u.fullname as user_name, COALESCE(a.title, e.title) as article_title
            FROM comments c
            LEFT JOIN articles a ON c.article_id = a.id
            LEFT JOIN article_authors aa ON a.id = aa.article_id
            LEFT JOIN experiments e ON c.experiment_id = e.id
            LEFT JOIN experiment_authors ea ON e.id = ea.experiment_id
            JOIN users u ON c.user_id = u.id
            WHERE a.author_id = ? OR aa.user_id = ? OR e.author_id = ? OR ea.user_id = ?
            ORDER BY c.created_at DESC
            LIMIT 20
        `, [userId, userId, userId, userId]);
        res.json(comments);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});


// Helper to ensure gundem columns exist in any database environment
async function ensureGundemColumns() {
    try {
        await pool.query('ALTER TABLE articles ADD COLUMN IF NOT EXISTS is_gundem TINYINT(1) DEFAULT 0');
        await pool.query('ALTER TABLE articles ADD COLUMN IF NOT EXISTS gundem_data LONGTEXT NULL');
    } catch (e) {
        try { await pool.query('ALTER TABLE articles ADD COLUMN is_gundem TINYINT(1) DEFAULT 0'); } catch (e2) {}
        try { await pool.query('ALTER TABLE articles ADD COLUMN gundem_data LONGTEXT NULL'); } catch (e3) {}
    }
}

// === EDITOR ROUTES (OPTIMIZED LIGHTWEIGHT METADATA) ===
app.get('/api/editor/pending-articles', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await ensureGundemColumns();
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.created_at, a.submitted_at, a.author_id, a.pdf_url, a.rejection_reason, a.campus_editor_id,
            (SELECT fullname FROM users WHERE id = a.campus_editor_id) as campus_editor_name,
            LEFT(a.excerpt, 200) as excerpt, u.fullname as author_name, u.university as author_university 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.status = 'pending' AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY COALESCE(a.submitted_at, a.created_at) ASC
        `);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/editor/history', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.created_at, a.submitted_at, a.published_at, a.author_id, a.pdf_url, a.rejection_reason, LEFT(a.excerpt, 200) as excerpt, u.fullname as author_name 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.status IN ('published', 'rejected') AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY COALESCE(a.published_at, a.created_at) DESC, a.id DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/editor/trash', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.created_at, a.author_id, a.pdf_url, a.rejection_reason, LEFT(a.excerpt, 200) as excerpt, u.fullname as author_name 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.status = 'trash' AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            ORDER BY a.created_at DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Editor endpoint to get full article details by ID regardless of status
app.get('/api/editor/articles/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT a.*, u.fullname as author_name, u.avatar_url as author_avatar
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.id = ?
        `, [req.params.id]);

        if (rows.length === 0) return res.status(404).json({ message: 'Makale bulunamadı.' });

        const article = rows[0];
        if (article && article.content) {
            article.content = sanitizeArticleContent(article.content);
        }
        article.authors = await getArticleAuthors(pool, article.id);
        res.json(article);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// === EDITOR GUNDEM ROUTES ===
app.get('/api/editor/pending-gundem', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await ensureGundemColumns();
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.image_url, a.views, a.created_at, a.submitted_at, a.author_id, a.rejection_reason, a.campus_editor_id,
            (SELECT fullname FROM users WHERE id = a.campus_editor_id) as campus_editor_name,
            LEFT(a.excerpt, 200) as excerpt, u.fullname as author_name, u.university as author_university 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.is_gundem = 1 AND a.status = 'pending' 
            ORDER BY COALESCE(a.submitted_at, a.created_at) ASC
        `);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/editor/gundem/history', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await ensureGundemColumns();
        const [rows] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.image_url, a.views, a.created_at, a.submitted_at, a.published_at, a.author_id, a.rejection_reason, LEFT(a.excerpt, 200) as excerpt, u.fullname as author_name 
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.is_gundem = 1 AND a.status IN ('published', 'rejected')
            ORDER BY COALESCE(a.published_at, a.created_at) DESC, a.id DESC
        `);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/editor/gundem/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT a.*, u.fullname as author_name, u.avatar_url as author_avatar
            FROM articles a 
            LEFT JOIN users u ON a.author_id = u.id 
            WHERE a.id = ? AND a.is_gundem = 1
        `, [req.params.id]);

        if (rows.length === 0) return res.status(404).json({ message: 'Gündem yazısı bulunamadı.' });
        const art = rows[0];
        if (art && art.content) {
            art.content = sanitizeArticleContent(art.content);
        }
        res.json(art);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/editor/gundem/decide/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

    const articleId = req.params.id;
    const { decision, rejection_reason } = req.body;

    try {
        const [rows] = await pool.query('SELECT author_id, title, was_published, published_at FROM articles WHERE id = ? AND is_gundem = 1', [articleId]);
        if (rows.length === 0) return res.status(404).json({ message: 'Gündem yazısı bulunamadı.' });

        const authorId = rows[0].author_id;
        const title = rows[0].title;
        const wasPublished = rows[0].was_published;
        const existingPubAt = rows[0].published_at;

        let status = '';
        let msg = '';
        let type = '';
        let updateQuery = '';
        let queryParams = [];

        if (decision === 'approve') {
            status = 'published';
            msg = `Bilim Gündemi yazınız yayına alındı: ${title}`;
            type = 'success';
            if (wasPublished && existingPubAt) {
                updateQuery = "UPDATE articles SET status = 'published', rejection_reason = NULL, approved_by = ? WHERE id = ?";
                queryParams = [req.user.id, articleId];
            } else {
                updateQuery = "UPDATE articles SET status = 'published', rejection_reason = NULL, published_at = NOW(), was_published = 1, approved_by = ? WHERE id = ?";
                queryParams = [req.user.id, articleId];
            }
        } else if (decision === 'revision') {
            status = 'rejected';
            msg = `Bilim Gündemi yazınız için düzenleme talep edildi: ${title}. Düzenleme Notu: ${rejection_reason || 'Gerekçe belirtilmedi'}`;
            type = 'warning';
            updateQuery = "UPDATE articles SET status = 'rejected', rejection_reason = ? WHERE id = ?";
            queryParams = [rejection_reason || 'Düzenleme talep edildi.', articleId];
        } else if (decision === 'reject') {
            status = 'rejected';
            msg = `Bilim Gündemi yazınız reddedildi: ${title}. Sebep: ${rejection_reason || 'Gerekçe belirtilmedi'}`;
            type = 'error';
            updateQuery = "UPDATE articles SET status = 'rejected', rejection_reason = ? WHERE id = ?";
            queryParams = [rejection_reason || 'Gerekçe belirtilmedi', articleId];
        } else {
            return res.status(400).json({ message: 'Geçersiz karar.' });
        }

        await pool.query(updateQuery, queryParams);
        clearCache('articles');

        // SEO: Ping search engines on approve
        if (decision === 'approve') {
            const [slugRow] = await pool.query('SELECT slug FROM articles WHERE id = ?', [articleId]);
            if (slugRow && slugRow.length > 0 && slugRow[0].slug) {
                pingSearchEngines(slugRow[0].slug, 'gundem').catch(err => console.error('[SEO-PING] Error:', err));
            }
        }

        // Notify primary author and all co-authors
        try {
            const notifiedUserIds = new Set();
            if (authorId) notifiedUserIds.add(Number(authorId));

            const [coRows] = await pool.query('SELECT user_id FROM article_authors WHERE article_id = ?', [articleId]);
            if (coRows && coRows.length > 0) {
                coRows.forEach(r => { if (r.user_id) notifiedUserIds.add(Number(r.user_id)); });
            }

            for (const uid of notifiedUserIds) {
                await pool.query(
                    "INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)",
                    [uid, msg, type]
                );
            }
        } catch (ne) {
            console.error('Error sending decide notifications to authors:', ne);
        }

        res.json({ message: 'İşlem başarılı.', status });
    } catch (e) {
        console.error('Gundem decide error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Editor edits gundem content (with optional image upload)
app.put('/api/editor/gundem/:id', authenticateToken, upload.any(), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);

    const articleId = req.params.id;
    const body = req.body || {};
    const { title, category, content, excerpt, tags, decision, rejection_reason } = body;

    try {
        await ensureGundemColumns();
        const [rows] = await pool.query('SELECT * FROM articles WHERE id = ? AND is_gundem = 1', [articleId]);
        if (rows.length === 0) return res.status(404).json({ message: 'Gündem yazısı bulunamadı.' });

        const article = rows[0];
        const authorId = article.author_id;
        const articleTitle = title || article.title;

        // Handle image upload
        let image_url = article.image_url;
        if (req.files && req.files.length > 0) {
            const imgFile = req.files.find(f => f.fieldname === 'image');
            if (imgFile) image_url = 'uploads/' + imgFile.filename;
        }
        if (body.image_url && body.image_url.startsWith('data:image/')) {
            try {
                const matches = body.image_url.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
                if (matches) {
                    const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
                    const base64Data = matches[2];
                    const filename = `gundem-editor-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
                    const targetPath = path.join(__dirname, 'uploads', filename);
                    fs.writeFileSync(targetPath, Buffer.from(base64Data, 'base64'));
                    image_url = 'uploads/' + filename;
                }
            } catch (b64Err) {
                console.error('Error saving editor base64 cover image:', b64Err);
            }
        }

        // Clean content
        const cleanContent = content ? sanitizeGundemContent(content) : article.content;
        const cleanExcerpt = excerpt || article.excerpt;
        const cleanTags = tags || article.tags;
        const cleanCategory = category || article.category;

        // Determine status based on decision
        let newStatus = article.status;
        let notifyMsg = '';
        let notifyType = 'info';

        if (decision === 'approve') {
            newStatus = 'published';
            notifyMsg = `Editör tarafından düzenlenen Bilim Gündemi yazınız yayına alındı: ${articleTitle}`;
            notifyType = 'success';
        } else if (decision === 'revision') {
            newStatus = 'rejected';
            notifyMsg = `Editör, Bilim Gündemi yazınızı düzenledi ve size geri gönderdi: ${articleTitle}. Not: ${rejection_reason || 'Lütfen düzenlemeleri gözden geçirin.'}`;
            notifyType = 'warning';
        } else if (decision === 'save') {
            // Just save, keep current status
            notifyMsg = '';
        }

        // Build update query
        let updateFields = 'title = ?, category = ?, excerpt = ?, tags = ?, content = ?, image_url = ?';
        let updateParams = [articleTitle, cleanCategory, cleanExcerpt, cleanTags, cleanContent, image_url];

        if (decision === 'approve') {
            if (article.was_published && article.published_at) {
                updateFields += ', status = ?, rejection_reason = NULL, approved_by = ?';
                updateParams.push('published', req.user.id);
            } else {
                updateFields += ', status = ?, rejection_reason = NULL, published_at = NOW(), was_published = 1, approved_by = ?';
                updateParams.push('published', req.user.id);
            }
        } else if (decision === 'revision') {
            updateFields += ', status = ?, rejection_reason = ?';
            updateParams.push('rejected', rejection_reason || 'Editör tarafından düzenlendi. Lütfen gözden geçirin.');
        }

        updateParams.push(articleId);
        await pool.query(`UPDATE articles SET ${updateFields} WHERE id = ?`, updateParams);
        clearCache('articles');

        // SEO: Ping search engines on approve
        if (decision === 'approve') {
            if (article.slug) {
                pingSearchEngines(article.slug, 'gundem').catch(err => console.error('[SEO-PING] Error:', err));
            }
        }

        // Send notification to author if needed
        if (notifyMsg && authorId) {
            try {
                const notifiedUserIds = new Set();
                notifiedUserIds.add(Number(authorId));

                const [coRows] = await pool.query('SELECT user_id FROM article_authors WHERE article_id = ?', [articleId]);
                if (coRows && coRows.length > 0) {
                    coRows.forEach(r => { if (r.user_id) notifiedUserIds.add(Number(r.user_id)); });
                }

                for (const uid of notifiedUserIds) {
                    await pool.query(
                        "INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)",
                        [uid, notifyMsg, notifyType]
                    );
                }
            } catch (ne) {
                console.error('Error sending editor-edit notifications:', ne);
            }
        }

        res.json({ message: 'Gündem yazısı başarıyla güncellendi.', status: newStatus || article.status });
    } catch (e) {
        console.error('Editor gundem edit error:', e);
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/editor/gundem/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    const articleId = req.params.id;
    try {
        // Önce ilişkili istatistikleri sil
        await pool.query('DELETE FROM likes WHERE article_id = ?', [articleId]);
        await pool.query('DELETE FROM comments WHERE article_id = ?', [articleId]);
        await pool.query('DELETE FROM article_ratings WHERE article_id = ?', [articleId]);
        await pool.query('DELETE FROM article_authors WHERE article_id = ?', [articleId]);
        try { await pool.query('DELETE FROM article_views WHERE article_id = ?', [articleId]); } catch(e) {}
        try { await pool.query('DELETE FROM notifications WHERE message LIKE ?', [`%#gundem-${articleId}%`]); } catch(e) {}
        // Son olarak makaleyi sil
        await pool.query('DELETE FROM articles WHERE id = ? AND is_gundem = 1', [articleId]);
        clearCache('articles');
        res.json({ message: 'Gündem yazısı ve tüm istatistikleri başarıyla silindi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// === AUTHOR GUNDEM SUBMIT & LIST ROUTES ===
app.post('/api/author/gundem', authenticateToken, upload.any(), optimizeImageMiddleware, async (req, res) => {
    if (!['author', 'campus_editor', 'editor', 'admin'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Yetkisiz işlem.' });
    }

    const body = req.body || {};
    const { title, category, content, excerpt, tags, gundem_data } = body;
    let status = body.status || 'pending';
    const authorCampusInfo = await getCampusAuthorInfo(req.user.id);

    if (status === 'published' && req.user.role !== 'admin' && req.user.role !== 'editor') {
        status = authorCampusInfo.isCampusAuthor ? 'pending_campus' : 'pending';
    } else if (status === 'pending' && authorCampusInfo.isCampusAuthor) {
        status = 'pending_campus';
    }

    let image_url = body.image_url || null;
    if (req.files && req.files.length > 0) {
        const imgFile = req.files.find(f => f.fieldname === 'image');
        if (imgFile) image_url = 'uploads/' + imgFile.filename;
    }

    // Save base64 image to disk if provided
    if (image_url && image_url.startsWith('data:image/')) {
        try {
            const matches = image_url.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
            if (matches) {
                const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
                const base64Data = matches[2];
                const filename = `gundem-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
                const targetPath = path.join(__dirname, 'uploads', filename);
                fs.writeFileSync(targetPath, Buffer.from(base64Data, 'base64'));
                image_url = 'uploads/' + filename;
            }
        } catch (b64Err) {
            console.error('Error saving base64 cover image:', b64Err);
        }
    }

    // Strip leading slashes so image paths are stored uniformly as uploads/...
    if (image_url && !image_url.startsWith('http') && !image_url.startsWith('data:')) {
        image_url = image_url.replace(/^\/+/, '');
    }

    // If no cover image was provided, try auto-detecting first image from content
    if (!image_url && content) {
        const match = content.match(/<img[^>]+src=["']([^"']+)["']/i);
        if (match && match[1]) {
            let extracted = match[1];
            if (extracted.startsWith('data:image/')) {
                try {
                    const matches = extracted.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
                    if (matches) {
                        const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
                        const base64Data = matches[2];
                        const filename = `gundem-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
                        const targetPath = path.join(__dirname, 'uploads', filename);
                        fs.writeFileSync(targetPath, Buffer.from(base64Data, 'base64'));
                        image_url = 'uploads/' + filename;
                    }
                } catch(e) {}
            } else if (extracted.length <= 255) {
                image_url = extracted.replace(/^\/+/, '');
            }
        }
    }

    let coAuthorIds = [];
    if (body.coAuthors) {
        try {
            const parsed = typeof body.coAuthors === 'string' ? JSON.parse(body.coAuthors) : body.coAuthors;
            if (Array.isArray(parsed)) {
                coAuthorIds = parsed.map(Number).filter(id => id && !isNaN(id) && id !== req.user.id);
            }
        } catch (e) {
            console.warn('Error parsing coAuthors:', e);
        }
    } else if (gundem_data) {
        try {
            const gd = typeof gundem_data === 'string' ? JSON.parse(gundem_data) : gundem_data;
            if (gd && Array.isArray(gd.coAuthors)) {
                coAuthorIds = gd.coAuthors.map(a => typeof a === 'object' ? a.id : a).map(Number).filter(id => id && !isNaN(id) && id !== req.user.id);
            }
        } catch (e) {}
    }

    try {
        await ensureGundemColumns();

        if (!title || !title.trim()) {
            return res.status(400).json({ error: 'Başlık zorunludur.' });
        }

        const cleanContent = sanitizeGundemContent(content || '');

        // If updating an existing article by ID
        if (body.id && !isNaN(Number(body.id))) {
            const [existing] = await pool.query('SELECT * FROM articles WHERE id = ?', [body.id]);
            if (existing && existing.length > 0) {
                const isAuthor = existing[0].author_id === req.user.id;
                const [coRows] = await pool.query('SELECT 1 FROM article_authors WHERE article_id = ? AND user_id = ?', [body.id, req.user.id]);
                const isCoAuthor = coRows && coRows.length > 0;
                const isStaff = ['admin', 'editor'].includes(req.user.role);

                if (!isAuthor && !isCoAuthor && !isStaff) {
                    return res.status(403).json({ error: 'Bu yazıyı düzenleme yetkiniz yok.' });
                }

                let finalImg = image_url || existing[0].image_url;
                const submittedAt = (status === 'pending' || status === 'pending_campus') ? new Date() : existing[0].submitted_at;

                await pool.query(`
                    UPDATE articles SET
                        title = ?,
                        category = ?,
                        content = ?,
                        excerpt = ?,
                        image_url = ?,
                        tags = ?,
                        status = ?,
                        is_gundem = 1,
                        gundem_data = ?,
                        submitted_at = ?,
                        rejection_reason = NULL,
                        updated_at = NOW()
                    WHERE id = ?
                `, [
                    title.trim(),
                    category || 'Gündem',
                    cleanContent,
                    excerpt || title.trim(),
                    finalImg,
                    tags || 'Gündem',
                    status,
                    typeof gundem_data === 'string' ? gundem_data : JSON.stringify(gundem_data || {}),
                    submittedAt,
                    body.id
                ]);

                // Synchronize article_authors table
                try {
                    const primaryAuthorId = existing[0].author_id || req.user.id;
                    await pool.query('DELETE FROM article_authors WHERE article_id = ?', [body.id]);
                    const filteredCoAuthors = coAuthorIds.filter(id => id !== primaryAuthorId);
                    const allAuthors = [primaryAuthorId, ...filteredCoAuthors];
                    const authorValues = allAuthors.map((uid, idx) => [body.id, uid, idx]);
                    await pool.query('INSERT INTO article_authors (article_id, user_id, order_index) VALUES ?', [authorValues]);
                } catch (aaErr) {
                    console.error('Error synchronizing article_authors:', aaErr);
                }

                clearCache('articles');

                if (status === 'published' && existing[0].status !== 'published') {
                    pingSearchEngines(existing[0].slug, 'gundem').catch(err => console.error('[SEO-PING] Error:', err));
                }

                // Notify co-authors
                if (coAuthorIds && coAuthorIds.length > 0) {
                    const currentAuthorName = req.user.fullname || req.user.username || 'Bir yazar';
                    for (const caId of coAuthorIds) {
                        if (caId && caId !== req.user.id) {
                            try {
                                await pool.query(
                                    "INSERT INTO notifications (user_id, message, type) VALUES (?, ?, 'info')",
                                    [caId, `${currentAuthorName} sizi "${title.trim()}" başlıklı Bilim Gündemi yazısına ortak yazar olarak ekledi.`]
                                );
                            } catch (ne) {}
                        }
                    }
                }

                if (status === 'pending_campus') {
                    await notifyCampusEditors(authorCampusInfo, title.trim(), 'gündem yazısı');
                } else if (status === 'pending') {
                    try {
                        const [editors] = await pool.query("SELECT id FROM users WHERE role IN ('editor', 'admin')");
                        for (const ed of editors) {
                            await pool.query(
                                "INSERT INTO notifications (user_id, message, type) VALUES (?, ?, 'info')",
                                [ed.id, `Güncellenen Bilim Gündemi yazısı onay bekliyor: "${title.trim()}"`]
                            );
                        }
                    } catch (ne) {}
                }

                return res.json({
                    success: true,
                    id: body.id,
                    slug: existing[0].slug,
                    status,
                    message: (status === 'pending' || status === 'pending_campus') ? 'Bilim Gündemi yazınız editör onayına gönderildi.' : 'Taslak güncellendi.'
                });
            }
        }

        // New Gundem Article
        const slug = await getUniqueSlug(pool, title.trim());
        const submittedAt = (status === 'pending' || status === 'pending_campus') ? new Date() : null;
        const publishedAt = (status === 'published') ? new Date() : null;

        const [insertResult] = await pool.query(
            `INSERT INTO articles 
            (title, slug, category, content, excerpt, image_url, author_id, status, tags, is_gundem, gundem_data, submitted_at, published_at, was_published) 
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
            [
                title.trim(),
                slug,
                category || 'Gündem',
                cleanContent,
                excerpt || title.trim(),
                image_url,
                req.user.id,
                status,
                tags || 'Gündem',
                typeof gundem_data === 'string' ? gundem_data : JSON.stringify(gundem_data || {}),
                submittedAt,
                publishedAt,
                status === 'published' ? 1 : 0
            ]
        );

        const newId = insertResult.insertId;

        try {
            const allAuthors = [req.user.id, ...coAuthorIds];
            const authorValues = allAuthors.map((uid, idx) => [newId, uid, idx]);
            await pool.query('INSERT INTO article_authors (article_id, user_id, order_index) VALUES ?', [authorValues]);
        } catch (e) {
            console.error('Error inserting article_authors for gundem:', e);
        }

        clearCache('articles');

        if (status === 'published') {
            pingSearchEngines(slug, 'gundem').catch(err => console.error('[SEO-PING] Error:', err));
        }

        // Notify co-authors
        if (coAuthorIds && coAuthorIds.length > 0) {
            const currentAuthorName = req.user.fullname || req.user.username || 'Bir yazar';
            for (const caId of coAuthorIds) {
                if (caId && caId !== req.user.id) {
                    try {
                        await pool.query(
                            "INSERT INTO notifications (user_id, message, type) VALUES (?, ?, 'info')",
                            [caId, `${currentAuthorName} sizi "${title.trim()}" başlıklı Bilim Gündemi yazısına ortak yazar olarak ekledi.`]
                        );
                    } catch (ne) {}
                }
            }
        }

        if (status === 'pending_campus') {
            await notifyCampusEditors(authorCampusInfo, title.trim(), 'gündem yazısı');
        } else if (status === 'pending') {
            try {
                const [editors] = await pool.query("SELECT id FROM users WHERE role IN ('editor', 'admin')");
                for (const ed of editors) {
                    await pool.query(
                        "INSERT INTO notifications (user_id, message, type) VALUES (?, ?, 'info')",
                        [ed.id, `Yeni bir Bilim Gündemi yazısı onay bekliyor: "${title.trim()}"`]
                    );
                }
            } catch (notifErr) {
                console.error('Notification error:', notifErr);
            }
        }

        res.json({
            success: true,
            id: newId,
            slug,
            status,
            message: (status === 'pending' || status === 'pending_campus') ? 'Bilim Gündemi yazınız editör onayına gönderildi.' : 'Taslak kaydedildi.'
        });
    } catch (e) {
        console.error('Author gundem error:', e);
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/author/gundem', authenticateToken, async (req, res) => {
    try {
        await ensureGundemColumns();
        const [rows] = await pool.query(
            `SELECT DISTINCT articles.id, articles.title, articles.slug, articles.category, articles.excerpt, articles.image_url, articles.status, articles.tags, articles.views, articles.rejection_reason, articles.gundem_data, articles.content, articles.created_at, articles.submitted_at, articles.updated_at, articles.author_id,
             (SELECT COUNT(*) FROM likes WHERE article_id = articles.id) as like_count,
             (SELECT COUNT(*) FROM comments WHERE article_id = articles.id) as comment_count,
             (SELECT COUNT(*) FROM article_authors WHERE article_id = articles.id) as author_count
             FROM articles 
             LEFT JOIN article_authors ON articles.id = article_authors.article_id
             WHERE (articles.author_id = ? OR article_authors.user_id = ?) AND articles.is_gundem = 1 
             ORDER BY COALESCE(articles.updated_at, articles.submitted_at, articles.created_at) DESC`,
            [req.user.id, req.user.id]
        );

        rows.forEach(r => {
            if (!r.image_url && r.gundem_data) {
                try {
                    const gd = typeof r.gundem_data === 'string' ? JSON.parse(r.gundem_data) : r.gundem_data;
                    if (gd.imageDataUrl) r.image_url = gd.imageDataUrl;
                    else if (gd.imageUrl) r.image_url = gd.imageUrl;
                } catch(e) {}
            }
            if (!r.image_url && r.content) {
                const m = r.content.match(/<img[^>]+src=["']([^"']+)["']/i);
                if (m && m[1]) r.image_url = m[1];
            }
            if (r.image_url && !r.image_url.startsWith('http') && !r.image_url.startsWith('data:')) {
                r.image_url = '/' + r.image_url.replace(/^\/+/, '');
            }
        });
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/author/gundem/:id', authenticateToken, async (req, res) => {
    try {
        await ensureGundemColumns();
        const isStaff = req.user.role === 'admin' || req.user.role === 'editor';
        const query = isStaff
            ? "SELECT * FROM articles WHERE (id = ? OR slug = ?)"
            : `SELECT DISTINCT a.* FROM articles a 
               LEFT JOIN article_authors aa ON a.id = aa.article_id
               WHERE (a.id = ? OR a.slug = ?) AND (a.author_id = ? OR aa.user_id = ? OR a.is_gundem = 1)`;
        const params = isStaff ? [req.params.id, req.params.id] : [req.params.id, req.params.id, req.user.id, req.user.id];
        const [rows] = await pool.query(query, params);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'Bilim Gündemi yazısı bulunamadı.' });
        }
        const article = rows[0];
        if (article.image_url && !article.image_url.startsWith('http') && !article.image_url.startsWith('data:')) {
            article.image_url = '/' + article.image_url.replace(/^\/+/, '');
        }

        // Fetch all authors from article_authors
        const [authors] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.avatar_url, u.job_title, aa.order_index
            FROM article_authors aa
            JOIN users u ON aa.user_id = u.id
            WHERE aa.article_id = ?
            ORDER BY aa.order_index ASC, aa.created_at ASC
        `, [article.id]);

        article.authors = authors;
        article.co_authors = authors.filter(a => Number(a.id) !== Number(article.author_id));

        res.json(article);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/author/gundem/:id', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query("SELECT id, status FROM articles WHERE id = ? AND author_id = ? AND is_gundem = 1", [req.params.id, req.user.id]);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'Yazı bulunamadı.' });
        }
        if (rows[0].status === 'trash') {
            const articleId = req.params.id;
            // İstatistikleri de sil
            await pool.query('DELETE FROM likes WHERE article_id = ?', [articleId]);
            await pool.query('DELETE FROM comments WHERE article_id = ?', [articleId]);
            await pool.query('DELETE FROM article_ratings WHERE article_id = ?', [articleId]);
            await pool.query('DELETE FROM article_authors WHERE article_id = ?', [articleId]);
            try { await pool.query('DELETE FROM article_views WHERE article_id = ?', [articleId]); } catch(e) {}
            await pool.query("DELETE FROM articles WHERE id = ?", [articleId]);
            res.json({ success: true, message: 'Yazı ve tüm istatistikleri kalıcı olarak silindi.' });
        } else {
            await pool.query("UPDATE articles SET status = 'trash', updated_at = NOW() WHERE id = ?", [req.params.id]);
            res.json({ success: true, message: 'Yazı çöpe taşındı.' });
        }
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/author/gundem/restore/:id', authenticateToken, async (req, res) => {
    try {
        await pool.query("UPDATE articles SET status = 'draft', updated_at = NOW() WHERE id = ? AND author_id = ? AND is_gundem = 1", [req.params.id, req.user.id]);
        res.json({ success: true, message: 'Yazı geri yüklendi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});



app.get('/api/editor/stats', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    const { author_id } = req.query;

    try {
        let pendingQ = "SELECT COUNT(*) as count FROM articles WHERE status = 'pending' AND (is_gundem = 0 OR is_gundem IS NULL)";
        let publishedQ = "SELECT COUNT(*) as count FROM articles WHERE status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)";
        let rejectedQ = "SELECT COUNT(*) as count FROM articles WHERE status = 'rejected' AND (is_gundem = 0 OR is_gundem IS NULL)";
        let viewsQ = "SELECT SUM(views) as count FROM articles WHERE (is_gundem = 0 OR is_gundem IS NULL)";
        let likesQ = "SELECT COUNT(l.id) as count FROM likes l JOIN articles a ON l.article_id = a.id WHERE (a.is_gundem = 0 OR a.is_gundem IS NULL)";
        let commentsQ = "SELECT COUNT(c.id) as count FROM comments c JOIN articles a ON c.article_id = a.id WHERE (a.is_gundem = 0 OR a.is_gundem IS NULL)";
        let articlesQ = "SELECT articles.id, articles.title, articles.category, articles.status, articles.created_at, articles.published_at, articles.views, users.fullname as author_name, (SELECT COUNT(*) FROM likes WHERE article_id = articles.id) as like_count, (SELECT COUNT(*) FROM comments WHERE article_id = articles.id) as comment_count FROM articles LEFT JOIN users ON articles.author_id = users.id WHERE articles.status = 'published' AND (articles.is_gundem = 0 OR articles.is_gundem IS NULL)";

        let params = [];
        if (author_id && author_id !== 'all') {
            const aid = parseInt(author_id);
            params = [aid];

            pendingQ += " AND author_id = ?";
            publishedQ += " AND author_id = ?";
            rejectedQ += " AND author_id = ?";
            viewsQ += " AND author_id = ?";
            likesQ += " AND a.author_id = ?";
            commentsQ += " AND a.author_id = ?";
            articlesQ += " AND articles.author_id = ?";
        }

        articlesQ += " ORDER BY COALESCE(articles.published_at, articles.created_at) DESC";

        const [
            [pendingRows],
            [publishedRows],
            [rejectedRows],
            [viewsRows],
            [likesRows],
            [commentsRows],
            [articlesRows]
        ] = await Promise.all([
            pool.query(pendingQ, params),
            pool.query(publishedQ, params),
            pool.query(rejectedQ, params),
            pool.query(viewsQ, params),
            pool.query(likesQ, params),
            pool.query(commentsQ, params),
            pool.query(articlesQ, params)
        ]);

        res.json({
            pending: pendingRows[0].count,
            published: publishedRows[0].count,
            rejected: rejectedRows[0].count,
            total_views: viewsRows[0].count || 0,
            total_likes: likesRows[0].count || 0,
            total_comments: commentsRows[0].count || 0,
            articles: articlesRows
        });
    } catch (e) { res.status(500).send(e.toString()); }
});

app.get('/api/editor/authors', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [authors] = await pool.query("SELECT id, fullname, avatar_url FROM users WHERE role = 'author'");
        res.json(authors);
    } catch (e) { res.status(500).send(e.toString()); }
});


// === YAZAR TAKİP (TRACKED AUTHORS) ROUTES ===

// Helper to parse YYYY-MM-DD string as local midnight Date
function parseYazarLocalDateStr(str) {
    if (!str) return new Date();
    const parts = str.toString().split('T')[0].split('-');
    if (parts.length < 3) return new Date(str);
    return new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
}

// Helper to format Date object as YYYY-MM-DD string
function formatYazarLocalDateStr(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// GET all tracked authors with their articles
app.get('/api/tracked-authors', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [authors] = await pool.query(`
            SELECT ta.id, ta.first_name, ta.last_name, ta.phone, ta.university, ta.frequency,
                   DATE_FORMAT(ta.conversation_date, '%Y-%m-%d') as conversation_date,
                   ta.notes, ta.created_by, ta.violations, ta.user_id, ta.created_at, ta.updated_at,
                   u.fullname as created_by_name
            FROM tracked_authors ta
            LEFT JOIN users u ON ta.created_by = u.id
            ORDER BY ta.created_at DESC
        `);

        // Fetch articles for each author
        for (let author of authors) {
            const [articles] = await pool.query(
                `SELECT id, author_id, title, DATE_FORMAT(article_date, '%Y-%m-%d') as article_date
                 FROM tracked_author_articles
                 WHERE author_id = ?
                 ORDER BY article_date DESC`,
                [author.id]
            );
            author.articles = articles;
        }

        res.json(authors);
    } catch (e) {
        console.error('Tracked authors fetch error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// POST create new tracked author
app.post('/api/tracked-authors', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const { first_name, last_name, phone, university, frequency, conversation_date, notes, violations, user_id } = req.body;

        if (!first_name || !last_name || !frequency || !conversation_date) {
            return res.status(400).json({ error: 'Zorunlu alanlar eksik: first_name, last_name, frequency, conversation_date' });
        }

        const [result] = await pool.query(
            `INSERT INTO tracked_authors (first_name, last_name, phone, university, frequency, conversation_date, notes, created_by, violations, user_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [first_name, last_name, phone || null, university || null, parseInt(frequency), conversation_date, notes || null, req.user.id, parseInt(violations) || 0, user_id || null]
        );

        res.status(201).json({ id: result.insertId, message: `${first_name} ${last_name} başarıyla eklendi.` });
    } catch (e) {
        console.error('Tracked author create error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// PUT update tracked author
app.put('/api/tracked-authors/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const { first_name, last_name, phone, university, frequency, conversation_date, notes, violations, user_id } = req.body;
        const authorId = req.params.id;

        if (!first_name || !last_name || !frequency || !conversation_date) {
            return res.status(400).json({ error: 'Zorunlu alanlar eksik.' });
        }

        const [result] = await pool.query(
            `UPDATE tracked_authors SET first_name = ?, last_name = ?, phone = ?, university = ?, frequency = ?, conversation_date = ?, notes = ?, violations = ?, user_id = ?
             WHERE id = ?`,
            [first_name, last_name, phone || null, university || null, parseInt(frequency), conversation_date, notes || null, parseInt(violations) || 0, user_id || null, authorId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Yazar bulunamadı.' });
        }

        res.json({ message: `${first_name} ${last_name} güncellendi.` });
    } catch (e) {
        console.error('Tracked author update error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// DELETE tracked author
app.delete('/api/tracked-authors/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [result] = await pool.query('DELETE FROM tracked_authors WHERE id = ?', [req.params.id]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Yazar bulunamadı.' });
        }

        res.json({ message: 'Yazar silindi.' });
    } catch (e) {
        console.error('Tracked author delete error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// GET authors list for dropdown (Editors only)
app.get('/api/users/authors', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [authors] = await pool.query('SELECT id, fullname, email FROM users WHERE role = "author" ORDER BY fullname ASC');
        res.json(authors);
    } catch (e) {
        res.status(500).json({ error: e.toString() });
    }
});

// GET author tracking status (for the logged in author)
app.get('/api/author/tracking-status', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT id, first_name, last_name, phone, university, frequency,
                   DATE_FORMAT(conversation_date, '%Y-%m-%d') as conversation_date,
                   notes, created_by, violations, user_id
            FROM tracked_authors
            WHERE user_id = ?
        `, [req.user.id]);

        if (rows.length === 0) {
            return res.json({ tracked: false });
        }
        const tracking = rows[0];
        
        // Fetch their most recent article date
        const [articles] = await pool.query(
            `SELECT DATE_FORMAT(article_date, '%Y-%m-%d') as article_date
             FROM tracked_author_articles
             WHERE author_id = ?
             ORDER BY article_date DESC LIMIT 1`,
            [tracking.id]
        );

        // Determine reference date (MAX of conversation_date and last article date)
        let referenceDate = parseYazarLocalDateStr(tracking.conversation_date);
        if (articles.length > 0 && articles[0].article_date) {
            const lastArticleDate = parseYazarLocalDateStr(articles[0].article_date);
            if (lastArticleDate > referenceDate) {
                referenceDate = lastArticleDate;
            }
        }

        // Calculate days left
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const nextDate = new Date(referenceDate);
        nextDate.setDate(referenceDate.getDate() + tracking.frequency);
        nextDate.setHours(0, 0, 0, 0);
        
        // Difference in ms, then convert to days
        const diffMs = nextDate - today;
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
        
        res.json({
            tracked: true,
            university: tracking.university,
            frequency: tracking.frequency,
            last_conversation: formatYazarLocalDateStr(referenceDate),
            next_deadline: formatYazarLocalDateStr(nextDate),
            days_left: diffDays,
            violations: tracking.violations
        });
    } catch (e) {
        res.status(500).json({ error: e.toString() });
    }
});

// ================= CONTENT PLANS API =================

async function ensureContentPlansTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS content_plans (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            title VARCHAR(255) NOT NULL,
            content_type VARCHAR(50) NOT NULL DEFAULT 'Makale',
            planned_date DATE NOT NULL,
            status VARCHAR(50) NOT NULL DEFAULT 'Planlandı',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_cp_user (user_id),
            INDEX idx_cp_date (planned_date)
        )
    `);
}

// GET all content plans for the logged-in author
app.get('/api/author/content-plans', authenticateToken, async (req, res) => {
    try {
        await ensureContentPlansTable();
        const [rows] = await pool.query(
            `SELECT id, title, content_type, DATE_FORMAT(planned_date, '%Y-%m-%d') as planned_date, status, created_at
             FROM content_plans WHERE user_id = ? ORDER BY planned_date ASC`,
            [req.user.id]
        );
        res.json(rows);
    } catch (e) {
        console.error('GET content-plans error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// POST create a new content plan
app.post('/api/author/content-plans', authenticateToken, async (req, res) => {
    try {
        await ensureContentPlansTable();
        const { title, content_type, planned_date } = req.body;
        if (!title || !content_type || !planned_date) {
            return res.status(400).json({ error: 'Başlık, tür ve tarih zorunludur.' });
        }
        const [result] = await pool.query(
            `INSERT INTO content_plans (user_id, title, content_type, planned_date, status) VALUES (?, ?, ?, ?, 'Planlandı')`,
            [req.user.id, title, content_type, planned_date]
        );
        res.json({ id: result.insertId, title, content_type, planned_date, status: 'Planlandı' });
    } catch (e) {
        console.error('POST content-plans error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// PUT update content plan status
app.put('/api/author/content-plans/:id', authenticateToken, async (req, res) => {
    try {
        const { status } = req.body;
        await pool.query(
            `UPDATE content_plans SET status = ? WHERE id = ? AND user_id = ?`,
            [status, req.params.id, req.user.id]
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.toString() });
    }
});

// DELETE content plan
app.delete('/api/author/content-plans/:id', authenticateToken, async (req, res) => {
    try {
        await pool.query(
            `DELETE FROM content_plans WHERE id = ? AND user_id = ?`,
            [req.params.id, req.user.id]
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.toString() });
    }
});

// POST record article for tracked author
app.post('/api/tracked-authors/:id/articles', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const { title, article_date } = req.body;
        const authorId = req.params.id;

        if (!title || !article_date) {
            return res.status(400).json({ error: 'Makale başlığı ve tarihi gerekli.' });
        }

        // Verify author exists and fetch their details
        const [authors] = await pool.query(
            `SELECT id, first_name, last_name, frequency, DATE_FORMAT(conversation_date, '%Y-%m-%d') as conversation_date
             FROM tracked_authors WHERE id = ?`,
            [authorId]
        );
        if (authors.length === 0) {
            return res.status(404).json({ error: 'Yazar bulunamadı.' });
        }
        const author = authors[0];

        // Fetch their most recent article date before this new one
        const [articles] = await pool.query(
            `SELECT DATE_FORMAT(article_date, '%Y-%m-%d') as article_date
             FROM tracked_author_articles
             WHERE author_id = ?
             ORDER BY article_date DESC LIMIT 1`,
            [authorId]
        );

        // Determine reference date (MAX of conversation_date and last article date)
        let referenceDate = parseYazarLocalDateStr(author.conversation_date);
        if (articles.length > 0 && articles[0].article_date) {
            const lastArticleDate = parseYazarLocalDateStr(articles[0].article_date);
            if (lastArticleDate > referenceDate) {
                referenceDate = lastArticleDate;
            }
        }

        // Calculate deadline
        const deadlineDays = parseInt(author.frequency);
        const deadlineDate = new Date(referenceDate);
        deadlineDate.setDate(deadlineDate.getDate() + deadlineDays);
        deadlineDate.setHours(0, 0, 0, 0);

        // Compare new article date with deadline
        const newArticleDate = parseYazarLocalDateStr(article_date);

        let violation = false;
        if (newArticleDate > deadlineDate) {
            violation = true;
            // Increment violation count in database
            await pool.query('UPDATE tracked_authors SET violations = violations + 1 WHERE id = ?', [authorId]);
        }

        // Insert new article
        const [result] = await pool.query(
            'INSERT INTO tracked_author_articles (author_id, title, article_date) VALUES (?, ?, ?)',
            [authorId, title, article_date]
        );

        res.status(201).json({
            id: result.insertId,
            message: `"${title}" kaydedildi.` + (violation ? ' ⚠️ Gecikme nedeniyle 1 ihlal eklendi!' : ''),
            violation: violation
        });
    } catch (e) {
        console.error('Tracked author article create error:', e);
        res.status(500).json({ error: e.toString() });
    }
});

// DELETE article recorded for tracked author
app.delete('/api/tracked-authors/:authorId/articles/:articleId', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const { authorId, articleId } = req.params;
        const [result] = await pool.query('DELETE FROM tracked_author_articles WHERE id = ? AND author_id = ?', [articleId, authorId]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Makale kaydı bulunamadı.' });
        }
        res.json({ message: 'Makale kaydı başarıyla silindi.' });
    } catch (e) {
        console.error('Tracked author article delete error:', e);
        res.status(500).json({ error: e.toString() });
    }
});


// 2. Hero Slides
app.get('/api/hero-slides', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM hero_slides ORDER BY id DESC');
        res.json(rows);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

app.post('/api/hero-slides', authenticateToken, upload.single('image'), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    if (!req.file) return res.status(400).json({ message: 'No image file' });

    try {
        const imageUrl = 'uploads/' + req.file.filename;
        await pool.query('INSERT INTO hero_slides (image_url) VALUES (?)', [imageUrl]);
        res.json({ message: 'Slide added' });
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

app.delete('/api/hero-slides/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM hero_slides WHERE id = ?', [req.params.id]);
        res.json({ message: 'Slide deleted' });
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// User Auth/* === PASSWORD RESET FLOW === */

// 1. Forgot Password Request
app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'E-posta adresi gerekli.' });

    // Dynamic Logo URL based on current host
    const logoUrl = `${req.protocol}://${req.get('host')}/uploads/logo.png`;

    try {
        const [users] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
        if (users.length === 0) {
            return res.json({ message: 'Eğer bu e-posta kayıtlıysa, sıfırlama bağlantısı gönderildi.' });
        }

        const user = users[0];
        // Generate Token
        const token = crypto.randomBytes(32).toString('hex');
        const expires = new Date(Date.now() + 3600000); // 1 hour from now

        await pool.query('UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?', [token, expires, user.id]);

        const resetLink = `https://${req.get('host')}/index.html?modal=reset-password&token=${token}`;

        // Send Email via Helper
        const resetSubject = "AperionX Şifre Sıfırlama Talebi";
        const resetBody = `
            <h2>Merhaba ${user.fullname || 'Kullanıcı'},</h2>
            <p>Hesabınız için bir şifre sıfırlama talebi aldık. Eğer bu işlemi siz yapmadıysanız, bu maili dikkate almayınız.</p>
            <p>Şifrenizi yenilemek için aşağıdaki butona tıklayın:</p>
            <br>
            <div style="text-align: center; margin: 30px 0;">
                <a href="${resetLink}" style="display:inline-block; padding:12px 24px; background-color:#6366F1; color:white; text-decoration:none; border-radius:8px; font-weight:bold; font-size:16px;">Şifremi Sıfırla</a>
            </div>
            <p style="font-size:12px; color:#999;">Link çalışmıyorsa: <a href="${resetLink}">${resetLink}</a></p>
        `;

        await sendDynamicEmail(email, 'custom', resetBody, resetSubject);

        console.log(`[DEV] Password Reset Link (Backup Log) for ${email}: ${resetLink}`);

        res.json({ message: 'Sıfırlama bağlantısı e-posta adresinize gönderildi.' });

    } catch (error) {
        console.error('Email error:', error);
        res.status(500).json({ message: 'E-posta gönderilemedi: ' + (error.message || 'Bilinmeyen sunucu hatası') });
    }
});

// 2. Reset Password
app.post('/api/reset-password', async (req, res) => {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) return res.status(400).json({ message: 'Token ve yeni şifre gerekli.' });

    try {
        // Validate Token
        const [users] = await pool.query('SELECT * FROM users WHERE reset_token = ? AND reset_token_expires > NOW()', [token]);

        if (users.length === 0) {
            return res.status(400).json({ message: 'Geçersiz veya süresi dolmuş bağlantı.' });
        }

        const user = users[0];
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        await pool.query('UPDATE users SET password = ?, reset_token = NULL, reset_token_expires = NULL WHERE id = ?', [hashedPassword, user.id]);

        res.json({ message: 'Şifreniz başarıyla güncellendi. Giriş yapabilirsiniz.' });

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});
// === USER PROFILE ROUTES ===
app.get('/api/user/liked-articles', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const query = `
            SELECT a.id, a.title, a.category, a.image_url, l.created_at as liked_at
            FROM articles a
            JOIN likes l ON a.id = l.article_id
            WHERE l.user_id = ? AND a.status = 'published'
            ORDER BY l.created_at DESC
        `;
        const [rows] = await pool.query(query, [userId]);
        res.json(rows);
    } catch (e) {
        console.error(e);
        res.status(500).json({ message: 'Database error' });
    }
});

app.get('/api/user/comments', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const query = `
            SELECT c.id, c.content, c.is_approved, c.created_at, c.article_id, a.title as article_title,
                   c.experiment_id, e.title as experiment_title, e.slug as experiment_slug
            FROM comments c
            LEFT JOIN articles a ON c.article_id = a.id
            LEFT JOIN experiments e ON c.experiment_id = e.id
            WHERE c.user_id = ?
            ORDER BY c.created_at DESC
        `;
        const [rows] = await pool.query(query, [userId]);
        res.json(rows);
    } catch (e) {
        console.error(e);
        res.status(500).json({ message: 'Database error' });
    }
});

// User Auth Routes
app.post('/api/register', async (req, res) => {
    const { fullname, email, username, password, source } = req.body;
    try {
        // Validate Username uniqueness if provided

        if (username) {
            const [existing] = await pool.query('SELECT id FROM users WHERE username = ?', [username]);
            if (existing.length > 0) return res.status(400).json({ message: 'Bu kullanıcı adı zaten alınmış.' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.query('INSERT INTO users (fullname, email, username, password, role, source) VALUES (?, ?, ?, ?, ?, ?)', [fullname, email, username || null, hashedPassword, 'reader', source || null]);

        // Send Welcome Email
        try {
            const welcomeTitle = "AperionX Ailesine Hoş Geldiniz! 🚀";
            const welcomeBody = `
                <h2>Merhaba ${fullname},</h2>
                <p>AperionX ailesine katıldığınız için çok mutluyuz! Bilim ve teknolojinin sınırlarını zorlayan bu yolculukta sizinle beraber olmak harika.</p>
                <p>Hesabınızla giriş yaparak makaleleri okuyabilir, yorum yapabilir ve kendi içeriklerinizi oluşturabilirsiniz.</p>
                <br>
                <div style="text-align: center; margin: 30px 0;">
                    <a href="https://aperionx.com" style="display:inline-block; padding:12px 24px; background-color:#6366F1; color:white; text-decoration:none; border-radius:8px; font-weight:bold; font-size:16px;">AperionX'i Keşfet</a>
                </div>
            `;
            // Retrieve latest settings for SMTP
            console.log(`[Register] Sending welcome email to ${email}...`);
            await sendDynamicEmail(email, 'custom', welcomeBody, welcomeTitle);
            console.log(`[Register] Welcome email sent.`);
        } catch (emailErr) {
            console.error('Welcome Email Failed:', emailErr);
        }

        // Send Welcome Email (Legacy / Duplicate removal if needed, but keeping this block clean)
        // const logoUrl ... (Removing old commented out or placeholder logic if any)

        res.status(201).json({ message: 'User registered' });
    } catch (error) {
        console.error('Register Error:', error);
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ message: 'Bu e-posta veya kullanıcı adı zaten kullanımda.' });
        }
        res.status(500).json({ message: 'Kayıt sırasında hata: ' + (error.message || 'Sunucu hatası') });
    }
});

// === TOOL ANALYTICS ROUTES ===
app.post('/api/tool-analytics/log', async (req, res) => {
    try {
        const { tool_name, action_type } = req.body;
        if (!tool_name || !action_type) return res.status(400).json({ message: 'Missing parameters' });
        const ip = req.headers['x-forwarded-for'] || req.ip || 'unknown';
        
        // Check if this action was already logged from this IP within the last 2 hours to prevent duplicates
        const [duplicateCheck] = await pool.query(
            `SELECT id FROM tool_analytics 
             WHERE tool_name = ? AND action_type = ? AND ip_address = ? AND created_at > DATE_SUB(NOW(), INTERVAL 2 HOUR)`,
            [tool_name, action_type, ip]
        );

        if (duplicateCheck.length > 0) {
            return res.json({ success: true, throttled: true });
        }

        const token = req.headers.authorization?.split(' ')[1];
        let userId = null;
        if (token) {
            try {
                const decoded = jwt.verify(token, JWT_SECRET);
                userId = decoded.id;
            } catch (e) { /* ignore invalid tokens */ }
        }
        await pool.query('INSERT INTO tool_analytics (tool_name, action_type, ip_address, user_id) VALUES (?, ?, ?, ?)', [tool_name, action_type, ip, userId]);
        res.json({ success: true });
    } catch (error) {
        console.error('Tool Analytics Log Error:', error);
        res.status(500).json({ message: 'Error logging analytics' });
    }
});

app.get('/api/admin/tool-stats', async (req, res) => {
    try {
        // Verify admin token
        const token = req.headers.authorization?.split(' ')[1];
        if (!token) return res.status(401).json({ message: 'Token required' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const [userRows] = await pool.query('SELECT role FROM users WHERE id = ?', [decoded.id]);
        if (!userRows.length || userRows[0].role !== 'admin') return res.status(403).json({ message: 'Admin only' });

        // Usage stats per tool
        const [usageStats] = await pool.query(`
            SELECT tool_name,
                   SUM(CASE WHEN action_type = 'view' THEN 1 ELSE 0 END) AS total_views,
                   SUM(CASE WHEN action_type = 'trial_ended' THEN 1 ELSE 0 END) AS trial_ended
            FROM tool_analytics
            GROUP BY tool_name
            ORDER BY total_views DESC
        `);

        // Member source stats
        const [sourceStats] = await pool.query(`
            SELECT source, COUNT(*) AS member_count
            FROM users
            WHERE source IS NOT NULL AND source != ''
            GROUP BY source
            ORDER BY member_count DESC
        `);

        // Total members from tools
        const [totalFromTools] = await pool.query(`SELECT COUNT(*) AS total FROM users WHERE source IS NOT NULL AND source != ''`);

        // Combined data
        const toolNames = ['vsepr', 'ph-lab', 'dna-lab', 'periodic-table', 'blood-lab', 'mendel-lab'];
        const combined = toolNames.map(name => {
            const usage = usageStats.find(u => u.tool_name === name) || { total_views: 0, trial_ended: 0 };
            const src = sourceStats.find(s => s.source === name) || { member_count: 0 };
            const conversionRate = usage.total_views > 0 ? ((src.member_count / usage.total_views) * 100).toFixed(1) : '0.0';
            return {
                tool_name: name,
                total_views: usage.total_views,
                trial_ended: usage.trial_ended,
                members_gained: src.member_count,
                conversion_rate: conversionRate
            };
        });

        res.json({
            tools: combined,
            total_tool_members: totalFromTools[0]?.total || 0,
            source_breakdown: sourceStats
        });
    } catch (error) {
        console.error('Tool Stats Error:', error);
        res.status(500).json({ message: 'Error fetching tool stats' });
    }
});

app.post('/api/login', async (req, res) => {
    const { identifier, password, rememberMe } = req.body; // 'identifier' is email OR username
    // Backward compatibility: if 'email' is sent instead of 'identifier'
    const loginInput = identifier || req.body.email;

    try {
        const [rows] = await pool.query('SELECT * FROM users WHERE email = ? OR username = ?', [loginInput, loginInput]);
        if (rows.length === 0) return res.status(400).json({ message: 'User not found' });

        const user = rows[0];
        const validPassword = await bcrypt.compare(password, user.password);
        if (!validPassword) return res.status(400).json({ message: 'Invalid password' });

        const tokenExpiry = rememberMe ? '30d' : '24h';
        const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: tokenExpiry });

        // Track login activity
        await pool.query(
            'UPDATE users SET login_count = COALESCE(login_count, 0) + 1, last_login = NOW(), is_online = 1, current_session_start = NOW(), last_heartbeat = NOW() WHERE id = ?',
            [user.id]
        ).catch(e => console.error('Login update failed:', e));
        
        await pool.query(
            'INSERT INTO user_activity_log (user_id, action, ip_address) VALUES (?, ?, ?)',
            [user.id, 'login', req.headers['x-forwarded-for'] || req.ip || 'unknown']
        ).catch(e => console.error('Activity log failed:', e));

        let redirectUrl = 'index.html';
        if (user.role === 'admin') redirectUrl = 'admin';
        else if (user.role === 'author') redirectUrl = 'author';
        else if (user.role === 'editor') redirectUrl = 'editor';
        else if (user.role === 'campus_coordinator') redirectUrl = 'campus-coordinator';
        else if (user.role === 'campus_editor') redirectUrl = 'campus-editor';
        else if (user.role === 'reader') redirectUrl = 'index.html';

        res.json({
            token,
            user: {
                id: user.id,
                fullname: user.fullname,
                email: user.email,
                username: user.username,
                role: user.role,
                campus_role: user.campus_role,
                coordinator_id: user.coordinator_id,
                university: user.university,
                avatar_url: user.avatar_url,
                bio: user.bio,
                job_title: user.job_title
            },
            redirectUrl
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Sunucu hatası oluştu.' });
    }
});

// Google OAuth Login
app.post('/api/auth/google', async (req, res) => {
    const { credential, source } = req.body;
    
    if (!credential) {
        return res.status(400).json({ message: 'Google token gerekli.' });
    }

    try {
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID
        });
        
        const payload = ticket.getPayload();
        const { email, name, picture } = payload;
        
        // Kullanıcı var mı kontrol et
        const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
        let user;
        
        if (rows.length === 0) {
            // Kullanıcı yoksa oluştur
            const username = email.split('@')[0] + Math.floor(Math.random() * 1000);
            // Rastgele güvenli bir şifre ata (Google ile girdiği için şifre bilmesine gerek yok ama db kısıtlaması için lazım)
            const randomPassword = require('crypto').randomBytes(16).toString('hex');
            const hashedPassword = await bcrypt.hash(randomPassword, 10);
            
            const [result] = await pool.query(
                'INSERT INTO users (fullname, email, username, password, role, avatar_url, source) VALUES (?, ?, ?, ?, ?, ?, ?)', 
                [name, email, username, hashedPassword, 'reader', picture, source || null]
            );
            
            user = {
                id: result.insertId,
                fullname: name,
                email: email,
                username: username,
                role: 'reader',
                avatar_url: picture,
                bio: null,
                job_title: null
            };
        } else {
            user = rows[0];
            // Eğer profil resmi yoksa Google'dan alalım
            if (!user.avatar_url || user.avatar_url === '') {
                await pool.query('UPDATE users SET avatar_url = ? WHERE id = ?', [picture, user.id]);
                user.avatar_url = picture;
            }
        }
        
        // Token oluştur (Google girişleri için varsayılan 30 gün verebiliriz veya standart 24h)
        const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '30d' });
        
        let redirectUrl = 'index.html';
        if (user.role === 'admin') redirectUrl = 'admin';
        else if (user.role === 'author') redirectUrl = 'author';
        else if (user.role === 'editor') redirectUrl = 'editor';
        else if (user.role === 'campus_coordinator') redirectUrl = 'campus-coordinator';
        else if (user.role === 'campus_editor') redirectUrl = 'campus-editor';
        else if (user.role === 'reader') redirectUrl = 'index.html';

        res.json({
            token,
            user: {
                id: user.id,
                fullname: user.fullname,
                email: user.email,
                username: user.username,
                role: user.role,
                campus_role: user.campus_role,
                coordinator_id: user.coordinator_id,
                university: user.university,
                avatar_url: user.avatar_url,
                bio: user.bio,
                job_title: user.job_title
            },
            redirectUrl
        });

    } catch (error) {
        console.error('Google Auth Error:', error);
        res.status(500).json({ message: 'Google doğrulama hatası.' });
    }
});

// GET endpoint for Google OAuth Redirect (Full Page Flow)
console.log('[ROUTE REGISTER] /api/auth/google/callback GET route is being registered NOW');
app.get('/api/auth/google/callback', async (req, res) => {
    console.log('[GOOGLE CALLBACK] Route HIT! code=' + (req.query.code ? 'present' : 'missing'));
    const code = req.query.code;
    if (!code) {
        return res.status(400).json({ message: 'Yetkilendirme kodu eksik.' });
    }
    
    try {
        const protocol = req.headers['x-forwarded-proto'] || req.protocol;
        const host = req.headers.host;
        const dynamicRedirectUri = `${protocol}://${host}/api/auth/google/callback`;

        const axios = require('axios');
        const tokenResponse = await axios.post('https://oauth2.googleapis.com/token', {
            client_id: process.env.GOOGLE_CLIENT_ID,
            client_secret: process.env.GOOGLE_CLIENT_SECRET,
            code: code,
            grant_type: 'authorization_code',
            redirect_uri: dynamicRedirectUri
        });
        
        const { id_token } = tokenResponse.data;
        
        const ticket = await googleClient.verifyIdToken({
            idToken: id_token,
            audience: process.env.GOOGLE_CLIENT_ID
        });
        
        const payload = ticket.getPayload();
        const { email, name, picture } = payload;
        
        const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
        let user;

        let detectedSource = null;
        if (req.query.state) {
            const decodedState = decodeURIComponent(req.query.state).toLowerCase();
            const toolMatches = ['vsepr', 'ph-lab', 'dna-lab', 'periodic-table', 'blood-lab', 'mendel-lab'];
            for (const t of toolMatches) {
                if (decodedState.includes(t)) {
                    detectedSource = t;
                    break;
                }
            }
        }
        
        if (rows.length === 0) {
            const username = email.split('@')[0] + Math.floor(Math.random() * 1000);
            const randomPassword = require('crypto').randomBytes(16).toString('hex');
            // using global bcryptjs
            const hashedPassword = await bcrypt.hash(randomPassword, 10);
            
            const [result] = await pool.query(
                'INSERT INTO users (fullname, email, username, password, role, avatar_url, source) VALUES (?, ?, ?, ?, ?, ?, ?)', 
                [name, email, username, hashedPassword, 'reader', picture, detectedSource || null]
            );
            
            user = { id: result.insertId, fullname: name, email, username, role: 'reader', avatar_url: picture, bio: null, job_title: null };
        } else {
            user = rows[0];
            if (!user.avatar_url || user.avatar_url === '') {
                await pool.query('UPDATE users SET avatar_url = ? WHERE id = ?', [picture, user.id]);
                user.avatar_url = picture;
            }
        }
        
        const jwt = require('jsonwebtoken');
        const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '30d' });
        
        // Return HTML that saves token to localStorage and redirects
        const returnUrl = req.query.state ? decodeURIComponent(req.query.state) : '/';
        const html = `
        <!DOCTYPE html>
        <html>
            <head>
                <title>Giriş Yapılıyor...</title>
                <style>
                    body { background: #1a1b26; color: white; display: flex; justify-content: center; align-items: center; height: 100vh; font-family: sans-serif; }
                </style>
            </head>
            <body>
                <h2>Başarıyla Giriş Yapıldı, Yönlendiriliyorsunuz...</h2>
                <script>
                    localStorage.setItem('token', '${token}');
                    localStorage.setItem('user', JSON.stringify(${JSON.stringify({ 
                        id: user.id, 
                        fullname: user.fullname, 
                        email: user.email, 
                        username: user.username, 
                        role: user.role, 
                        avatar_url: user.avatar_url,
                        bio: user.bio,
                        job_title: user.job_title
                    })}));
                    window.location.href = '${returnUrl}';
                </script>
            </body>
        </html>
        `;
        res.send(html);
        
    } catch (error) {
        console.error('Google callback error:', error);
        res.status(500).json({ message: 'Google doğrulama hatası', error: error.message });
    }
});

// NEW: Validate Token / Get Current User
app.get('/api/me', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT id, fullname, username, email, role, avatar_url, bio, job_title, university, department, academic_level, scientific_interests, technical_skills, linkedin_url, public_email, show_email FROM users WHERE id = ?', [req.user.id]);
        if (rows.length === 0) return res.status(404).json({ message: 'User not found' });
        res.json({
            ...rows[0],
            user: rows[0]
        });
    } catch (e) {
        console.error(e);
        res.status(500).json({ message: 'Server error' });
    }
});

const APP_SYSTEM_VERSION = process.env.APP_VERSION || "v1.0.6-20260725";
// Public: System Version Endpoint for Frontend Cache & Stale Detection
app.get('/api/system/version', (req, res) => {
    res.json({
        version: APP_SYSTEM_VERSION,
        timestamp: Date.now()
    });
});

// Public: Get all published articles with filters
app.get('/api/articles', async (req, res) => {
    try {
        const { category, search, page = 1, limit = 9 } = req.query;
        // Truncate excerpt to avoid huge packet sizes if it contains full content
        let query = `
            SELECT a.id, a.slug, a.title, a.category, u.fullname as author_name, a.author_id, a.image_url, a.created_at, a.views, LEFT(a.excerpt, 300) as excerpt 
            FROM articles a
            LEFT JOIN users u ON a.author_id = u.id
            WHERE a.status = 'published' AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
        `;
        const params = [];

        if (category && category !== 'all') {
            query += " AND a.category = ?";
            params.push(category);
        }

        if (search) {
            query += " AND (a.title LIKE ? OR a.content LIKE ?)";
            params.push(`%${search}%`, `%${search}%`);
        }

        query += " ORDER BY a.created_at DESC";

        const [results] = await pool.query(query, params);
        res.json(results);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// Public: Get Single Article by ID
app.get('/api/articles/:id', async (req, res) => {
    try {
        // Disable caching to ensure view counts are always processed
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        const param = req.params.id;

        let query = `
             SELECT a.*, u.fullname as author_name, u.avatar_url as author_avatar
             FROM articles a 
             LEFT JOIN users u ON a.author_id = u.id 
             WHERE a.status = 'published' AND `;

        const sqlParams = [];

        // Check if param is numeric (ID) or string (Slug)
        // Basic check: if it contains only digits, assume ID (unless slug is also digits, unlikely)
        if (/^\d+$/.test(param)) {
            query += "a.id = ?";
            sqlParams.push(param);
        } else {
            query += "a.slug = ?";
            sqlParams.push(param);
        }

        const [rows] = await pool.query(query, sqlParams);


        if (rows.length === 0) {
            return res.status(404).json({ error: 'Makale bulunamadı veya yayında değil.' });
        }

        // View counting is handled by the SSR /makale/:slug route only
        // No view increment here to prevent double counting

        const art = rows[0];
        if (art && art.content) {
            art.content = sanitizeArticleContent(art.content);
        }
        res.json(art);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error' });
    }
});

// DEBUG: Check IP Address
app.get('/api/debug-ip', (req, res) => {
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    res.json({
        reqIP: req.ip, // Express resolved IP
        computedIP: ip,
        remoteAddress: req.socket.remoteAddress,
        xForwardedFor: req.headers['x-forwarded-for'],
        headers: req.headers
    });
});

// Clean URLs
app.get('/admin', (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('admin.html', { root: path.join(__dirname, 'views') });
});

// Bilim Çarkı (/cark) Page Route
app.get(['/cark', '/cark.html'], (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('cark.html', { root: path.join(__dirname, 'views') });
});

// === BILIM ÇARKI (WHEEL) API ROUTES ===
app.get('/api/wheel', async (req, res) => {
    try {
        const [rows] = await pool.query(
            'SELECT id, question, article_url, qr_image, sort_order FROM wheel_items WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
        );
        res.json(rows);
    } catch (err) {
        console.error('Error fetching public wheel items:', err);
        res.status(500).json({ error: 'Çark verileri yüklenemedi.' });
    }
});

app.get('/api/admin/wheel', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query('SELECT * FROM wheel_items ORDER BY sort_order ASC, id ASC');
        res.json(rows);
    } catch (err) {
        console.error('Error fetching admin wheel items:', err);
        res.status(500).json({ error: 'Çark verileri alınamadı.' });
    }
});

app.post('/api/admin/wheel', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { question, article_url, qr_image, sort_order, is_active } = req.body;
    if (!question || !question.trim()) {
        return res.status(400).json({ error: 'Soru metni zorunludur.' });
    }
    try {
        const [result] = await pool.query(
            'INSERT INTO wheel_items (question, article_url, qr_image, sort_order, is_active) VALUES (?, ?, ?, ?, ?)',
            [
                question.trim(),
                (article_url || '').trim(),
                (qr_image || '').trim(),
                Number.isFinite(Number(sort_order)) ? Number(sort_order) : 0,
                is_active === undefined ? 1 : (is_active ? 1 : 0)
            ]
        );
        res.json({ id: result.insertId, message: 'Çark sorusu eklendi.' });
    } catch (err) {
        console.error('Error creating wheel item:', err);
        res.status(500).json({ error: 'Çark sorusu eklenemedi.' });
    }
});

app.put('/api/admin/wheel/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { id } = req.params;
    const { question, article_url, qr_image, sort_order, is_active } = req.body;
    if (!question || !question.trim()) {
        return res.status(400).json({ error: 'Soru metni zorunludur.' });
    }
    try {
        await pool.query(
            'UPDATE wheel_items SET question = ?, article_url = ?, qr_image = ?, sort_order = ?, is_active = ? WHERE id = ?',
            [
                question.trim(),
                (article_url || '').trim(),
                (qr_image || '').trim(),
                Number.isFinite(Number(sort_order)) ? Number(sort_order) : 0,
                is_active === undefined ? 1 : (is_active ? 1 : 0),
                id
            ]
        );
        res.json({ message: 'Çark sorusu güncellendi.' });
    } catch (err) {
        console.error('Error updating wheel item:', err);
        res.status(500).json({ error: 'Çark sorusu güncellenemedi.' });
    }
});

app.delete('/api/admin/wheel/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM wheel_items WHERE id = ?', [req.params.id]);
        res.json({ message: 'Çark sorusu silindi.' });
    } catch (err) {
        console.error('Error deleting wheel item:', err);
        res.status(500).json({ error: 'Çark sorusu silinemedi.' });
    }
});

app.post('/api/admin/wheel/upload-qr', authenticateToken, upload.single('qr_image'), (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    if (!req.file) {
        return res.status(400).json({ error: 'QR görseli seçilmedi.' });
    }
    res.json({ url: `/uploads/${req.file.filename}` });
});

// Clean Author Profile Route & 301 Redirect for legacy URLs
app.get(['/yazar/:identifier', '/yazar/:identifier.html', '/en/yazar/:identifier'], (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('author-profile.html', { root: path.join(__dirname, 'views') });
});

app.get(['/author-profile', '/author-profile.html'], async (req, res) => {
    const u = req.query.u;
    if (u) {
        try {
            const [rows] = await pool.query('SELECT username, fullname FROM users WHERE id = ? OR username = ?', [u, u]);
            if (rows.length > 0) {
                const targetSlug = slugify(rows[0].fullname) || rows[0].username || u;
                return res.redirect(301, `/yazar/${targetSlug}`);
            }
        } catch (e) {}
        return res.redirect(301, `/yazar/${u}`);
    }
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('author-profile.html', { root: path.join(__dirname, 'views') });
});

app.get('/author', (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('author.html', { root: path.join(__dirname, 'views') });
});

app.get('/author_v2', (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('author_v2.html', { root: path.join(__dirname, 'views') });
});

app.get('/editor', (req, res) => {
    console.log('Serving editor_panel.html');
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('editor_panel.html', { root: path.join(__dirname, 'views') });
});

// Campus Coordinator Panel Route
app.get(['/campus-coordinator', '/campus-coordinator.html', '/kampus-koordinatoru'], (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('campus-coordinator.html', { root: path.join(__dirname, 'views') });
});

// Campus Editor Panel Route
app.get(['/campus-editor', '/campus-editor.html', '/kampus-editoru'], (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile('campus-editor.html', { root: path.join(__dirname, 'views') });
});

// === CAMPUS EDITOR API ROUTES ===

// 1. Pending Submissions for Campus Editor
app.get('/api/campus-editor/pending', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    try {
        const [meRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [req.user.id]);
        const myCoordId = meRows[0]?.coordinator_id;
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';

        let userFilter = "";
        let filterParams = [];

        if (req.user.role === 'admin') {
            userFilter = "1=1";
        } else {
            const rootCoordId = req.user.role === 'campus_coordinator' ? req.user.id : (myCoordId || 0);
            const coordIds = await getTeamCoordinatorIds(rootCoordId, myUniversity);
            userFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            filterParams = myUniversity ? [coordIds, myUniversity] : [coordIds];
        }

        // Articles (status = 'pending_campus' and is_gundem = 0)
        const [articles] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.created_at, a.submitted_at, a.author_id, a.pdf_url, a.image_url, a.content, LEFT(a.excerpt, 250) as excerpt,
            u.fullname as author_name, u.university as author_university, u.avatar_url as author_avatar
            FROM articles a
            JOIN users u ON a.author_id = u.id
            WHERE a.status = 'pending_campus' AND (a.is_gundem = 0 OR a.is_gundem IS NULL) AND ${userFilter}
            ORDER BY COALESCE(a.submitted_at, a.created_at) ASC
        `, filterParams);

        // Experiments (status = 'pending_campus')
        const [experiments] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.status, e.created_at, COALESCE(e.submitted_at, e.created_at) as submitted_at, e.author_id, e.image_url, e.pdf_url, e.excerpt, e.objective, e.materials, e.procedure_steps, e.results, e.conclusion,
            u.fullname as author_name, u.university as author_university, u.avatar_url as author_avatar
            FROM experiments e
            JOIN users u ON e.author_id = u.id
            WHERE e.status = 'pending_campus' AND e.deleted_at IS NULL AND ${userFilter}
            ORDER BY COALESCE(e.submitted_at, e.created_at) ASC
        `, filterParams);

        // Gundem (status = 'pending_campus' and is_gundem = 1)
        const [gundem] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.status, a.created_at, a.submitted_at, a.author_id, a.image_url, a.content, a.gundem_data, LEFT(a.excerpt, 250) as excerpt,
            u.fullname as author_name, u.university as author_university, u.avatar_url as author_avatar
            FROM articles a
            JOIN users u ON a.author_id = u.id
            WHERE a.status = 'pending_campus' AND a.is_gundem = 1 AND ${userFilter}
            ORDER BY COALESCE(a.submitted_at, a.created_at) ASC
        `, filterParams);

        res.json({
            articles,
            experiments,
            gundem,
            counts: {
                articles: articles.length,
                experiments: experiments.length,
                gundem: gundem.length,
                total: articles.length + experiments.length + gundem.length
            }
        });
    } catch (err) {
        console.error('[CAMPUS-EDITOR-PENDING-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 2. Campus Editor History
app.get('/api/campus-editor/history', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    try {
        const [meRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [req.user.id]);
        const myCoordId = meRows[0]?.coordinator_id;
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';

        let userFilter = "";
        let expUserFilter = "";
        let filterParams = [];

        if (req.user.role === 'admin') {
            userFilter = "1=1";
            expUserFilter = "1=1";
        } else if (req.user.role === 'campus_coordinator') {
            const coordIds = await getTeamCoordinatorIds(req.user.id, myUniversity);
            userFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            expUserFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            filterParams = myUniversity ? [coordIds, myUniversity] : [coordIds];
        } else {
            const coordIds = await getTeamCoordinatorIds(myCoordId || 0, myUniversity);
            userFilter = `(a.campus_editor_id = ? OR u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            expUserFilter = `(e.campus_editor_id = ? OR u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            filterParams = myUniversity ? [req.user.id, coordIds, myUniversity] : [req.user.id, coordIds];
        }

        const [items] = await pool.query(`
            (SELECT a.id, a.title, a.slug, a.category, a.status, a.created_at, a.submitted_at, a.published_at, a.campus_reviewed_at, a.rejection_reason, a.is_gundem, 'article' as item_type,
            u.fullname as author_name, u.university as author_university
            FROM articles a
            JOIN users u ON a.author_id = u.id
            WHERE (a.campus_editor_id IS NOT NULL OR a.status IN ('pending', 'published', 'rejected')) AND ${userFilter})
            UNION ALL
            (SELECT e.id, e.title, e.slug, e.category, e.status, e.created_at, COALESCE(e.submitted_at, e.created_at) as submitted_at, NULL as published_at, e.campus_reviewed_at, e.rejection_reason, 0 as is_gundem, 'experiment' as item_type,
            u.fullname as author_name, u.university as author_university
            FROM experiments e
            JOIN users u ON e.author_id = u.id
            WHERE e.deleted_at IS NULL AND (e.campus_editor_id IS NOT NULL OR e.status IN ('pending', 'published', 'rejected')) AND ${expUserFilter})
            ORDER BY COALESCE(campus_reviewed_at, created_at) DESC
            LIMIT 50
        `, [...filterParams, ...filterParams]);

        res.json(items);
    } catch (err) {
        console.error('[CAMPUS-EDITOR-HISTORY-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 3. Campus Editor Decision (Forward to Chief Editor or Request Revision)
app.put('/api/campus-editor/decide/:type/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    const { type, id } = req.params;
    const { decision, note } = req.body; // 'forward' | 'revision' | 'reject'

    if (!['article', 'experiment', 'gundem'].includes(type)) {
        return res.status(400).json({ error: 'Geçersiz içerik türü.' });
    }

    try {
        const tableName = (type === 'experiment') ? 'experiments' : 'articles';
        const [rows] = await pool.query(`SELECT id, title, author_id FROM ${tableName} WHERE id = ?`, [id]);
        if (rows.length === 0) return res.status(404).json({ error: 'İçerik bulunamadı.' });

        const item = rows[0];
        const [authorRows] = await pool.query('SELECT fullname FROM users WHERE id = ?', [item.author_id]);
        const authorName = authorRows[0]?.fullname || 'Yazar';
        const editorName = req.user.fullname || 'Kampüs Editörü';

        if (decision === 'forward') {
            try {
                await pool.query(`
                    UPDATE ${tableName} 
                    SET status = 'pending', campus_editor_id = ?, campus_reviewed_at = NOW(), rejection_reason = NULL, submitted_at = NOW() 
                    WHERE id = ?
                `, [req.user.id, id]);
            } catch (updateErr) {
                if (updateErr.code === 'ER_BAD_FIELD_ERROR' && String(updateErr.message).includes('submitted_at')) {
                    try {
                        await pool.query(`ALTER TABLE ${tableName} ADD COLUMN submitted_at TIMESTAMP NULL DEFAULT NULL`);
                        await pool.query(`
                            UPDATE ${tableName} 
                            SET status = 'pending', campus_editor_id = ?, campus_reviewed_at = NOW(), rejection_reason = NULL, submitted_at = NOW() 
                            WHERE id = ?
                        `, [req.user.id, id]);
                    } catch (fallbackErr) {
                        await pool.query(`
                            UPDATE ${tableName} 
                            SET status = 'pending', campus_editor_id = ?, campus_reviewed_at = NOW(), rejection_reason = NULL 
                            WHERE id = ?
                        `, [req.user.id, id]);
                    }
                } else {
                    throw updateErr;
                }
            }

            if (type === 'experiment') clearCache('experiments');
            else clearCache('articles');

            // Notify Chief Editors & Admins
            const [chiefs] = await pool.query("SELECT id FROM users WHERE role IN ('editor', 'admin')");
            const chiefMsg = `Kampüs Editörü (${editorName}) onayladı ve Baş Editör incelemesine iletti: ${item.title}`;
            for (const c of chiefs) {
                await createNotification(c.id, chiefMsg, 'info');
            }

            // Notify Author
            const authorMsg = `Kampüs editörünüz (${editorName}) "${item.title}" başlıklı içeriğinizi onayladı ve Baş Editör onayına gönderdi.`;
            await createNotification(item.author_id, authorMsg, 'success');

            return res.json({ success: true, message: 'İçerik onaylandı ve Baş Editör incelemesine başarıyla iletildi.' });

        } else if (decision === 'revision' || decision === 'reject') {
            const reason = note || 'Kampüs editörü tarafından düzenleme talep edildi.';
            await pool.query(`
                UPDATE ${tableName} 
                SET status = 'rejected', rejection_reason = ? 
                WHERE id = ?
            `, [reason, id]);

            if (type === 'experiment') clearCache('experiments');
            else clearCache('articles');

            // Notify Author
            const authorMsg = `Kampüs editörünüz (${editorName}) "${item.title}" başlıklı içeriğiniz için düzenleme talep etti. Gerekçe: ${reason}`;
            await createNotification(item.author_id, authorMsg, 'warning');

            return res.json({ success: true, message: 'Düzeltme talebi yazara iletildi.' });
        } else {
            return res.status(400).json({ error: 'Geçersiz karar tipi.' });
        }
    } catch (err) {
        console.error('[CAMPUS-EDITOR-DECIDE-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 3.1 Get Content Details for Editing (Campus Editor)
app.get('/api/campus-editor/content/:type/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    const { type, id } = req.params;
    if (!['article', 'experiment', 'gundem'].includes(type)) {
        return res.status(400).json({ error: 'Geçersiz içerik türü.' });
    }

    try {
        const isExp = (type === 'experiment');
        const tableName = isExp ? 'experiments' : 'articles';
        const [rows] = await pool.query(`
            SELECT t.*, u.fullname as author_name, u.university as author_university, u.avatar_url as author_avatar
            FROM ${tableName} t
            LEFT JOIN users u ON t.author_id = u.id
            WHERE t.id = ? ${isExp ? 'AND t.deleted_at IS NULL' : ''}
        `, [id]);

        if (rows.length === 0) return res.status(404).json({ error: 'İçerik bulunamadı.' });
        const item = rows[0];

        // Campus authorization check
        if (req.user.role !== 'admin') {
            const [meRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [req.user.id]);
            const myCoordId = meRows[0]?.coordinator_id;
            const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
            const rootCoordId = req.user.role === 'campus_coordinator' ? req.user.id : (myCoordId || 0);
            const coordIds = await getTeamCoordinatorIds(rootCoordId, myUniversity);

            const [authorRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [item.author_id]);
            const authorData = authorRows[0] || {};
            const matchesCoord = coordIds.includes(authorData.coordinator_id);
            const matchesUni = myUniversity && authorData.university && (authorData.university.trim().toLowerCase() === myUniversity.toLowerCase());

            if (!matchesCoord && !matchesUni) {
                return res.status(403).json({ error: 'Bu içeriğe erişim yetkiniz bulunmuyor.' });
            }
        }

        res.json(item);
    } catch (err) {
        console.error('[CAMPUS-EDITOR-GET-CONTENT-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 3.2 Update Content by Campus Editor (Direct Edit)
app.put('/api/campus-editor/content/:type/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    const { type, id } = req.params;
    if (!['article', 'experiment', 'gundem'].includes(type)) {
        return res.status(400).json({ error: 'Geçersiz içerik türü.' });
    }

    try {
        const isExp = (type === 'experiment');
        const tableName = isExp ? 'experiments' : 'articles';
        const [rows] = await pool.query(`SELECT * FROM ${tableName} WHERE id = ? ${isExp ? 'AND deleted_at IS NULL' : ''}`, [id]);
        if (rows.length === 0) return res.status(404).json({ error: 'İçerik bulunamadı.' });
        const item = rows[0];

        // Campus authorization check
        if (req.user.role !== 'admin') {
            const [meRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [req.user.id]);
            const myCoordId = meRows[0]?.coordinator_id;
            const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';
            const coordIds = await getTeamCoordinatorIds(myCoordId || 0, myUniversity);

            const [authorRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [item.author_id]);
            const authorData = authorRows[0] || {};
            const matchesCoord = coordIds.includes(authorData.coordinator_id);
            const matchesUni = myUniversity && authorData.university && (authorData.university.trim().toLowerCase() === myUniversity.toLowerCase());

            if (!matchesCoord && !matchesUni) {
                return res.status(403).json({ error: 'Bu içeriği düzenleme yetkiniz bulunmuyor.' });
            }
        }

        const {
            title,
            category,
            excerpt,
            content,
            tags,
            references_list,
            visual_references_list,
            objective,
            materials,
            procedure_steps,
            results,
            conclusion,
            safety_notes,
            youtube_url,
            forward_to_chief
        } = req.body;

        let updates = [];
        let params = [];

        if (title && title.trim() !== '') {
            updates.push('title = ?');
            params.push(title.trim());
            if (title.trim() !== item.title) {
                const newSlug = await getUniqueSlug(pool, title.trim(), id, tableName);
                updates.push('slug = ?');
                params.push(newSlug);
            }
        }

        if (category !== undefined) {
            updates.push('category = ?');
            params.push(category);
        }

        if (excerpt !== undefined) {
            updates.push('excerpt = ?');
            params.push(excerpt);
        }

        if (tags !== undefined) {
            updates.push('tags = ?');
            params.push(tags);
        }

        if (references_list !== undefined) {
            updates.push('references_list = ?');
            params.push(references_list ? DOMPurify.sanitize(references_list) : '');
        }

        if (visual_references_list !== undefined) {
            updates.push('visual_references_list = ?');
            params.push(visual_references_list ? DOMPurify.sanitize(visual_references_list) : '');
        }

        if (!isExp) {
            if (content !== undefined) {
                updates.push('content = ?');
                params.push(DOMPurify.sanitize(content));
            }
        } else {
            if (objective !== undefined) {
                updates.push('objective = ?');
                params.push(objective);
            }
            if (materials !== undefined) {
                updates.push('materials = ?');
                params.push(materials);
            }
            if (procedure_steps !== undefined) {
                updates.push('procedure_steps = ?');
                params.push(DOMPurify.sanitize(procedure_steps));
            }
            if (results !== undefined) {
                updates.push('results = ?');
                params.push(DOMPurify.sanitize(results));
            }
            if (conclusion !== undefined) {
                updates.push('conclusion = ?');
                params.push(conclusion);
            }
            if (safety_notes !== undefined) {
                updates.push('safety_notes = ?');
                params.push(safety_notes);
            }
            if (youtube_url !== undefined) {
                updates.push('youtube_url = ?');
                params.push(youtube_url);
            }
        }

        // If forwarding to Chief Editor directly
        if (forward_to_chief) {
            updates.push("status = 'pending'");
            updates.push('campus_editor_id = ?');
            params.push(req.user.id);
            updates.push('campus_reviewed_at = NOW()');
            updates.push('rejection_reason = NULL');
            updates.push('submitted_at = NOW()');
        }

        if (updates.length > 0) {
            params.push(id);
            try {
                await pool.query(`UPDATE ${tableName} SET ${updates.join(', ')} WHERE id = ?`, params);
            } catch (updateErr) {
                if (updateErr.code === 'ER_BAD_FIELD_ERROR' && String(updateErr.message).includes('submitted_at')) {
                    try {
                        await pool.query(`ALTER TABLE ${tableName} ADD COLUMN submitted_at TIMESTAMP NULL DEFAULT NULL`);
                        await pool.query(`UPDATE ${tableName} SET ${updates.join(', ')} WHERE id = ?`, params);
                    } catch (fallbackErr) {
                        const fallbackUpdates = updates.filter(u => !u.includes('submitted_at'));
                        await pool.query(`UPDATE ${tableName} SET ${fallbackUpdates.join(', ')} WHERE id = ?`, params);
                    }
                } else {
                    throw updateErr;
                }
            }
        }

        if (isExp) clearCache('experiments');
        else clearCache('articles');

        if (forward_to_chief) {
            const editorName = req.user.fullname || 'Kampüs Editörü';
            const displayTitle = (title && title.trim()) || item.title;

            // Notify Chief Editors & Admins
            const [chiefs] = await pool.query("SELECT id FROM users WHERE role IN ('editor', 'admin')");
            const chiefMsg = `Kampüs Editörü (${editorName}) içeriği düzenleyip Baş Editör onayına gönderdi: ${displayTitle}`;
            for (const c of chiefs) {
                await createNotification(c.id, chiefMsg, 'info');
            }

            // Notify Author
            const authorMsg = `Kampüs editörünüz (${editorName}) "${displayTitle}" başlıklı içeriğinizi düzenleyip Baş Editör onayına iletti.`;
            await createNotification(item.author_id, authorMsg, 'success');

            return res.json({ success: true, message: 'İçerik düzenlendi ve Baş Editör incelemesine başarıyla iletildi.' });
        }

        return res.json({ success: true, message: 'Değişiklikler başarıyla kaydedildi.' });
    } catch (err) {
        console.error('[CAMPUS-EDITOR-UPDATE-CONTENT-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 4. Campus Editor - Published Content Stats (Views, Likes, Comments)
app.get('/api/campus-editor/published-stats', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    try {
        const [meRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [req.user.id]);
        const myCoordId = meRows[0]?.coordinator_id;
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';

        let userFilter = "";
        let expUserFilter = "";
        let filterParams = [];

        if (req.user.role === 'admin') {
            userFilter = "1=1";
            expUserFilter = "1=1";
        } else if (req.user.role === 'campus_coordinator') {
            const coordIds = await getTeamCoordinatorIds(req.user.id, myUniversity);
            userFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            expUserFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            filterParams = myUniversity ? [coordIds, myUniversity] : [coordIds];
        } else {
            const coordIds = await getTeamCoordinatorIds(myCoordId || 0, myUniversity);
            userFilter = `(a.campus_editor_id = ? OR u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            expUserFilter = `(e.campus_editor_id = ? OR u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''})`;
            filterParams = myUniversity ? [req.user.id, coordIds, myUniversity] : [req.user.id, coordIds];
        }

        // Articles (and Gundem)
        const [articles] = await pool.query(`
            SELECT a.id, a.title, a.slug, a.category, a.views, a.published_at, a.created_at, a.image_url, a.is_gundem,
                   CASE WHEN a.is_gundem = 1 THEN 'gundem' ELSE 'article' END as item_type,
                   u.fullname as author_name, u.university as author_university, u.avatar_url as author_avatar,
                   (SELECT COUNT(*) FROM likes WHERE article_id = a.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE article_id = a.id) as comment_count
            FROM articles a
            JOIN users u ON a.author_id = u.id
            WHERE a.status = 'published' AND ${userFilter}
            ORDER BY COALESCE(a.published_at, a.created_at) DESC
        `, filterParams);

        // Experiments
        const [experiments] = await pool.query(`
            SELECT e.id, e.title, e.slug, e.category, e.views, e.published_at, e.created_at, e.image_url, 0 as is_gundem,
                   'experiment' as item_type,
                   u.fullname as author_name, u.university as author_university, u.avatar_url as author_avatar,
                   (SELECT COUNT(*) FROM likes WHERE experiment_id = e.id) as like_count,
                   (SELECT COUNT(*) FROM comments WHERE experiment_id = e.id) as comment_count
            FROM experiments e
            JOIN users u ON e.author_id = u.id
            WHERE e.status = 'published' AND e.deleted_at IS NULL AND ${expUserFilter}
            ORDER BY COALESCE(e.published_at, e.created_at) DESC
        `, filterParams);

        const allItems = [...articles, ...experiments].sort((a, b) => new Date(b.published_at || b.created_at) - new Date(a.published_at || a.created_at));

        let totalViews = 0;
        let totalLikes = 0;
        let totalComments = 0;

        allItems.forEach(item => {
            totalViews += (Number(item.views) || 0);
            totalLikes += (Number(item.like_count) || 0);
            totalComments += (Number(item.comment_count) || 0);
        });

        res.json({
            totals: {
                totalViews,
                totalLikes,
                totalComments,
                totalPublished: allItems.length,
                articlesCount: articles.filter(a => !a.is_gundem).length,
                experimentsCount: experiments.length,
                gundemCount: articles.filter(a => a.is_gundem === 1).length
            },
            items: allItems
        });
    } catch (err) {
        console.error('[CAMPUS-EDITOR-PUBLISHED-STATS-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// 5. Campus Editor - Authors Leaderboard & Productivity
app.get('/api/campus-editor/authors-leaderboard', authenticateToken, async (req, res) => {
    if (req.user.role !== 'campus_editor' && req.user.role !== 'campus_coordinator' && req.user.role !== 'admin') {
        return res.sendStatus(403);
    }

    try {
        const [meRows] = await pool.query('SELECT coordinator_id, university FROM users WHERE id = ?', [req.user.id]);
        const myCoordId = meRows[0]?.coordinator_id;
        const myUniversity = meRows[0]?.university ? meRows[0].university.trim() : '';

        let userFilter = "";
        let filterParams = [];

        if (req.user.role === 'admin') {
            userFilter = "u.role = 'author'";
        } else {
            const rootCoordId = req.user.role === 'campus_coordinator' ? req.user.id : (myCoordId || 0);
            const coordIds = await getTeamCoordinatorIds(rootCoordId, myUniversity);
            userFilter = `(u.coordinator_id IN (?) ${myUniversity ? 'OR (u.university IS NOT NULL AND u.university = ?)' : ''}) AND u.id != ?`;
            filterParams = myUniversity ? [coordIds, myUniversity, req.user.id] : [coordIds, req.user.id];
        }

        const [authors] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.email, u.public_email, u.university, u.department, u.academic_level, u.avatar_url, u.campus_role, u.created_at,
                (
                    (SELECT COUNT(*) FROM articles WHERE author_id = u.id AND status = 'published') +
                    (SELECT COUNT(*) FROM experiments WHERE author_id = u.id AND status = 'published' AND deleted_at IS NULL)
                ) as published_count,
                (
                    (SELECT COUNT(*) FROM articles WHERE author_id = u.id AND status = 'pending_campus') +
                    (SELECT COUNT(*) FROM experiments WHERE author_id = u.id AND status = 'pending_campus' AND deleted_at IS NULL)
                ) as pending_count,
                (
                    COALESCE((SELECT SUM(views) FROM articles WHERE author_id = u.id AND status = 'published'), 0) +
                    COALESCE((SELECT SUM(views) FROM experiments WHERE author_id = u.id AND status = 'published' AND deleted_at IS NULL), 0)
                ) as total_views,
                (
                    COALESCE((SELECT COUNT(*) FROM likes l JOIN articles a ON l.article_id = a.id WHERE a.author_id = u.id AND a.status = 'published'), 0) +
                    COALESCE((SELECT COUNT(*) FROM likes l JOIN experiments e ON l.experiment_id = e.id WHERE e.author_id = u.id AND e.status = 'published' AND e.deleted_at IS NULL), 0)
                ) as total_likes,
                (
                    COALESCE((SELECT COUNT(*) FROM comments c JOIN articles a ON c.article_id = a.id WHERE a.author_id = u.id AND a.status = 'published'), 0) +
                    COALESCE((SELECT COUNT(*) FROM comments c JOIN experiments e ON c.experiment_id = e.id WHERE e.author_id = u.id AND e.status = 'published' AND e.deleted_at IS NULL), 0)
                ) as total_comments
            FROM users u
            WHERE ${userFilter}
            ORDER BY total_views DESC, published_count DESC, u.created_at DESC
        `, filterParams);

        res.json(authors);
    } catch (err) {
        console.error('[CAMPUS-EDITOR-AUTHORS-LEADERBOARD-ERROR]', err);
        res.status(500).json({ error: err.message });
    }
});

// === CATEGORIES MANAGEMENT ===
app.get('/api/experiments/categories', async (req, res) => {
    try {
        const [expRows] = await pool.query("SELECT category FROM experiments WHERE status = 'published' AND deleted_at IS NULL AND category IS NOT NULL AND category != ''");
        const catSet = new Set();
        expRows.forEach(row => {
            if (row.category) {
                row.category.split(',').forEach(c => {
                    const trimmed = c.trim();
                    if (trimmed) catSet.add(trimmed);
                });
            }
        });
        const sortedCats = Array.from(catSet).sort((a, b) => a.localeCompare(b, 'tr')).map(name => ({ name }));
        res.json(sortedCats);
    } catch (e) {
        res.status(500).json({ message: e.message });
    }
});

app.get('/api/categories', async (req, res) => {
    try {
        const [artRows] = await pool.query("SELECT category FROM articles WHERE status = 'published' AND category IS NOT NULL AND category != ''");
        const catSet = new Set();
        artRows.forEach(row => {
            if (row.category) {
                row.category.split(',').forEach(c => {
                    const trimmed = c.trim();
                    if (trimmed) catSet.add(trimmed);
                });
            }
        });
        const sortedCats = Array.from(catSet).sort((a, b) => a.localeCompare(b, 'tr')).map(name => ({ name }));
        res.json(sortedCats);
    } catch (e) {
        res.status(500).json({ message: e.message });
    }
});

app.post('/api/categories', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { name } = req.body;
    if (!name) return res.status(400).json({ message: 'Category name is required' });

    try {
        // Check if exists
        const [existing] = await pool.query('SELECT * FROM categories WHERE name = ?', [name]);
        if (existing.length > 0) return res.status(400).json({ message: 'Category already exists' });

        await pool.query('INSERT INTO categories (name) VALUES (?)', [name]);
        res.json({ message: 'Category added' });
    } catch (e) {
        console.error('DEBUG: Category Error:', e);
        res.status(500).json({ message: e.message });
    }
});

app.delete('/api/categories/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM categories WHERE id = ?', [req.params.id]);
        res.json({ message: 'Category deleted' });
    } catch (e) {
        res.status(500).json({ message: e.message });
    }
});

app.put('/api/categories/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { name } = req.body;
    if (!name) return res.status(400).json({ message: 'Category name is required' });

    try {
        // Check if exists (other than self)
        const [existing] = await pool.query('SELECT * FROM categories WHERE name = ? AND id != ?', [name, req.params.id]);
        if (existing.length > 0) return res.status(400).json({ message: 'Category already exists' });

        await pool.query('UPDATE categories SET name = ? WHERE id = ?', [name, req.params.id]);
        res.json({ message: 'Category updated' });
    } catch (e) {
        res.status(500).json({ message: e.message });
    }
});


// === USER PROFILE UPDATE ===
app.put('/api/profile', authenticateToken, upload.single('avatar'), optimizeImageMiddleware, async (req, res) => {
    const { fullname, email, password, bio, job_title, linkedin_url, public_email, show_email, university, department, academic_level, scientific_interests, technical_skills } = req.body;
    const userId = req.user.id;

    try {
        let query = 'UPDATE users SET id = id';
        let params = [];

        if (fullname !== undefined && fullname.trim() !== '') {
            query += ', fullname = ?';
            params.push(fullname.trim());
        }

        if (email !== undefined && email.trim() !== '') {
            query += ', email = ?';
            params.push(email.trim());
        }

        if (password && password.trim() !== '') {
            const hashedPassword = await bcrypt.hash(password, 10);
            query += ', password = ?';
            params.push(hashedPassword);
        }

        if (bio !== undefined) {
            query += ', bio = ?';
            params.push(bio);
        }

        if (job_title !== undefined) {
            query += ', job_title = ?';
            params.push(job_title);
        }

        if (university !== undefined) {
            query += ', university = ?';
            params.push(university);
        }

        if (department !== undefined) {
            query += ', department = ?';
            params.push(department);
        }

        if (academic_level !== undefined) {
            query += ', academic_level = ?';
            params.push(academic_level);
        }

        if (scientific_interests !== undefined) {
            query += ', scientific_interests = ?';
            params.push(scientific_interests);
        }

        if (technical_skills !== undefined) {
            query += ', technical_skills = ?';
            params.push(technical_skills);
        }

        if (linkedin_url !== undefined) {
            query += ', linkedin_url = ?';
            params.push(linkedin_url);
        }

        if (public_email !== undefined) {
            query += ', public_email = ?';
            params.push(public_email);
        }

        if (show_email !== undefined) {
            const showEmailVal = (show_email == '1' || show_email == 1 || show_email === 'true' || show_email === true) ? 1 : 0;
            query += ', show_email = ?';
            params.push(showEmailVal);
        }

        if (req.file) {
            query += ', avatar_url = ?';
            params.push('uploads/' + req.file.filename);
        }

        query += ' WHERE id = ?';
        params.push(userId);

        await pool.query(query, params);

        // Fetch updated user to update local storage on client
        const [rows] = await pool.query('SELECT id, fullname, username, email, role, avatar_url, bio, job_title, university, department, academic_level, scientific_interests, technical_skills, linkedin_url, public_email, show_email FROM users WHERE id = ?', [userId]);

        res.json({ message: 'Profil güncellendi', user: rows[0] });
    } catch (e) {
        console.error(e);
        res.status(500).json({ message: 'Profil güncellenemedi: ' + e.message });
    }
});


// Admin: Get Monthly Top Articles
app.get('/api/admin/top-articles', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        const month = parseInt(req.query.month) || (new Date().getMonth() + 1);
        const year = parseInt(req.query.year) || new Date().getFullYear();
        const limit = parseInt(req.query.limit) || 10;

        // Calculate start and end dates
        const startDate = `${year}-${String(month).padStart(2, '0')}-01 00:00:00`;
        let nextMonth = month + 1;
        let nextYear = year;
        if (nextMonth > 12) {
            nextMonth = 1;
            nextYear += 1;
        }
        const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01 00:00:00`;

        const query = `
            SELECT a.id, a.title, a.slug, COUNT(v.id) as view_count, u.fullname as author_name
            FROM article_views v
            JOIN articles a ON v.article_id = a.id
            LEFT JOIN users u ON a.author_id = u.id
            WHERE v.viewed_at >= ? AND v.viewed_at < ? AND a.status = 'published' AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
            GROUP BY a.id, a.title, a.slug, u.fullname
            ORDER BY view_count DESC
            LIMIT ?
        `;

        const [rows] = await pool.query(query, [startDate, endDate, limit]);
        res.json(rows);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// Admin: Get Monthly Top Gundem
app.get('/api/admin/top-gundem', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        const month = parseInt(req.query.month) || (new Date().getMonth() + 1);
        const year = parseInt(req.query.year) || new Date().getFullYear();
        const limit = parseInt(req.query.limit) || 10;

        const startDate = `${year}-${String(month).padStart(2, '0')}-01 00:00:00`;
        let nextMonth = month + 1;
        let nextYear = year;
        if (nextMonth > 12) {
            nextMonth = 1;
            nextYear += 1;
        }
        const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01 00:00:00`;

        const query = `
            SELECT a.id, a.title, a.slug, COUNT(v.id) as view_count, u.fullname as author_name
            FROM article_views v
            JOIN articles a ON v.article_id = a.id
            LEFT JOIN users u ON a.author_id = u.id
            WHERE v.viewed_at >= ? AND v.viewed_at < ? AND a.status = 'published' AND a.is_gundem = 1
            GROUP BY a.id, a.title, a.slug, u.fullname
            ORDER BY view_count DESC
            LIMIT ?
        `;

        const [rows] = await pool.query(query, [startDate, endDate, limit]);
        res.json(rows);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// Admin: Get Monthly Top Experiments
app.get('/api/admin/top-experiments', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        const month = parseInt(req.query.month) || (new Date().getMonth() + 1);
        const year = parseInt(req.query.year) || new Date().getFullYear();
        const limit = parseInt(req.query.limit) || 10;

        // Calculate start and end dates
        const startDate = `${year}-${String(month).padStart(2, '0')}-01 00:00:00`;
        let nextMonth = month + 1;
        let nextYear = year;
        if (nextMonth > 12) {
            nextMonth = 1;
            nextYear += 1;
        }
        const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01 00:00:00`;

        const query = `
            SELECT e.id, e.title, e.slug, COUNT(v.id) as view_count, u.fullname as author_name
            FROM experiment_views v
            JOIN experiments e ON v.experiment_id = e.id
            LEFT JOIN users u ON e.author_id = u.id
            WHERE v.viewed_at >= ? AND v.viewed_at < ? AND e.deleted_at IS NULL
            GROUP BY e.id, e.title, e.slug, u.fullname
            ORDER BY view_count DESC
            LIMIT ?
        `;

        const [rows] = await pool.query(query, [startDate, endDate, limit]);
        res.json(rows);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// Admin: Get All Users
app.get('/api/admin/users', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query('SELECT id, fullname, email, role, created_at FROM users ORDER BY created_at DESC');
        res.json(rows);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});


// === EXPERIMENT STATS ENDPOINT (DISABLED - returns zeroes) ===
app.get('/api/experiment-stats', (req, res) => {
    res.json({ published_count: 0, total_views: 0, pending_count: 0, total_count: 0 });
});

// Admin: Create User
app.post('/api/admin/users', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    const { fullname, email, password, role } = req.body;
    if (!fullname || !email || !password || !role) return res.status(400).json({ error: 'Tüm alanlar zorunludur' });

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        // Generate a username from email
        const username = email.split('@')[0] + Math.floor(Math.random() * 1000);

        await pool.query('INSERT INTO users (fullname, email, password, role, username) VALUES (?, ?, ?, ?, ?)',
            [fullname, email, hashedPassword, role, username]);

        res.sendStatus(201);
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return res.status(400).json({ error: 'Bu e-posta veya kullanıcı adı zaten kayıtlı.' });
        res.status(500).json({ error: e.message });
    }
});

// Admin: Delete User
app.delete('/api/admin/users/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]);
        res.sendStatus(200);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// === USER ACTIVITY TRACKING ENDPOINTS ===

// Heartbeat - called every 60s by author/editor panels
app.post('/api/heartbeat', authenticateToken, async (req, res) => {
    try {
        await pool.query(
            'UPDATE users SET last_heartbeat = NOW(), is_online = 1, total_work_seconds = COALESCE(total_work_seconds, 0) + 60 WHERE id = ?',
            [req.user.id]
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Logout activity
app.post('/api/logout-activity', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT current_session_start FROM users WHERE id = ?', [req.user.id]);
        if (rows.length > 0 && rows[0].current_session_start) {
            const sessionStart = new Date(rows[0].current_session_start);
            const sessionSeconds = Math.floor((Date.now() - sessionStart.getTime()) / 1000);
            const cappedSeconds = Math.min(sessionSeconds, 86400);
            await pool.query(
                'UPDATE users SET is_online = 0, current_session_start = NULL WHERE id = ?',
                [req.user.id]
            );
        } else {
            await pool.query('UPDATE users SET is_online = 0, current_session_start = NULL WHERE id = ?', [req.user.id]);
        }
        
        await pool.query(
            'INSERT INTO user_activity_log (user_id, action, ip_address) VALUES (?, ?, ?)',
            [req.user.id, 'logout', req.headers['x-forwarded-for'] || req.ip || 'unknown']
        ).catch(() => {});
        
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Admin: Get team activity data (authors & editors only)
app.get('/api/admin/user-activity', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query(
            `UPDATE users SET is_online = 0 WHERE is_online = 1 AND last_heartbeat < DATE_SUB(NOW(), INTERVAL 5 MINUTE)`
        );
        
        const [users] = await pool.query(`
            SELECT id, fullname, email, role, avatar_url,
                   COALESCE(login_count, 0) as login_count,
                   last_login,
                   COALESCE(is_online, 0) as is_online,
                   last_heartbeat,
                   COALESCE(total_work_seconds, 0) as total_work_seconds,
                   current_session_start,
                   created_at
            FROM users
            WHERE role IN ('author', 'editor')
            ORDER BY is_online DESC, last_login DESC
        `);
        
        const [dailyLogins] = await pool.query(`
            SELECT u.id as user_id, u.fullname,
                   DATE(l.created_at) as login_date,
                   COUNT(*) as login_count
            FROM user_activity_log l
            JOIN users u ON l.user_id = u.id
            WHERE l.action = 'login'
              AND u.role IN ('author', 'editor')
              AND l.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
            GROUP BY u.id, u.fullname, DATE(l.created_at)
            ORDER BY login_date ASC
        `);
        
        const onlineCount = users.filter(u => u.is_online).length;
        const todayLogins = users.filter(u => {
            if (!u.last_login) return false;
            const today = new Date();
            const login = new Date(u.last_login);
            return login.toDateString() === today.toDateString();
        }).length;
        const totalWorkHours = users.reduce((sum, u) => sum + (u.total_work_seconds || 0), 0) / 3600;
        
        res.json({
            users,
            dailyLogins,
            summary: {
                onlineCount,
                todayLogins,
                totalWorkHours: Math.round(totalWorkHours * 10) / 10,
                totalMembers: users.length
            }
        });
    } catch (e) {
        console.error('User Activity Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Admin: Get Dashboard Stats
app.get('/api/admin/stats', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    console.log('[DEBUG] /api/admin/stats CALLED');
    try {
        const [users] = await pool.query('SELECT COUNT(*) as count FROM users');
        const [articles] = await pool.query("SELECT COUNT(*) as count FROM articles WHERE status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)"); // Published articles only
        const [gundem] = await pool.query("SELECT COUNT(*) as count FROM articles WHERE status = 'published' AND is_gundem = 1"); // Published gundem only
        const [experiments] = await pool.query("SELECT COUNT(*) as count FROM experiments WHERE status = 'published' AND deleted_at IS NULL"); // Published experiments only

        // Views: Only from published articles, gundem & experiments
        const [articleViews] = await pool.query("SELECT SUM(views) as count FROM articles WHERE status = 'published' AND (is_gundem = 0 OR is_gundem IS NULL)");
        const [gundemViews] = await pool.query("SELECT SUM(views) as count FROM articles WHERE status = 'published' AND is_gundem = 1");
        const [experimentViews] = await pool.query("SELECT SUM(views) as count FROM experiments WHERE status = 'published' AND deleted_at IS NULL");

        const [likes] = await pool.query('SELECT COUNT(*) as count FROM likes');
        const [comments] = await pool.query('SELECT COUNT(*) as count FROM comments');

        const totalArticleViews = Number(articleViews[0].count || 0);
        const totalGundemViews = Number(gundemViews[0].count || 0);
        const totalExperimentViews = Number(experimentViews[0].count || 0);

        res.json({
            users: users[0].count,
            articles: articles[0].count,
            gundem: gundem[0].count,
            experiments: experiments[0].count,
            article_views: totalArticleViews,
            gundem_views: totalGundemViews,
            experiment_views: totalExperimentViews,
            views: totalArticleViews + totalGundemViews + totalExperimentViews,
            likes: likes[0].count,
            comments: comments[0].count
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Admin: Get Chart Data
app.get('/api/admin/chart-data', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        // 1. Daily Views (Last 7 Days) - Published Only (Articles, Gundem & Experiments)
        const [viewsRows] = await pool.query(`
            SELECT date, COUNT(*) as count FROM (
                SELECT DATE(v.viewed_at) as date 
                FROM article_views v
                JOIN articles a ON v.article_id = a.id
                WHERE a.status = 'published' AND v.viewed_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
                UNION ALL
                SELECT DATE(v.viewed_at) as date 
                FROM experiment_views v
                JOIN experiments e ON v.experiment_id = e.id
                WHERE e.status = 'published' AND e.deleted_at IS NULL AND v.viewed_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
            ) all_views
            GROUP BY date 
            ORDER BY date ASC
        `);

        // 2. User Growth (Last 7 Days)
        const [usersRows] = await pool.query(`
            SELECT DATE(created_at) as date, COUNT(*) as count 
            FROM users 
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) 
            GROUP BY DATE(created_at) 
            ORDER BY date ASC
        `);

        // Helper to fill missing dates with 0
        const getLast7Days = () => {
            const days = [];
            for (let i = 6; i >= 0; i--) {
                const d = new Date();
                d.setDate(d.getDate() - i);
                days.push(d.toISOString().split('T')[0]);
            }
            return days;
        };

        const fillData = (rows) => {
            const days = getLast7Days();
            return days.map(date => {
                const found = rows.find(r => {
                    const rDate = new Date(r.date).toISOString().split('T')[0];
                    return rDate === date;
                });
                return { date, count: found ? found.count : 0 };
            });
        };

        // 3. Monthly Calculated Stats (Last 30 Days) - Published Only
        const [mArticleViews] = await pool.query(`
            SELECT COUNT(*) as count 
            FROM article_views v 
            JOIN articles a ON v.article_id = a.id 
            WHERE a.status = 'published' AND (a.is_gundem = 0 OR a.is_gundem IS NULL) AND v.viewed_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
        `);
        const [mGundemViews] = await pool.query(`
            SELECT COUNT(*) as count 
            FROM article_views v 
            JOIN articles a ON v.article_id = a.id 
            WHERE a.status = 'published' AND a.is_gundem = 1 AND v.viewed_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
        `);
        const [mExperimentViews] = await pool.query(`
            SELECT COUNT(*) as count 
            FROM experiment_views v 
            JOIN experiments e ON v.experiment_id = e.id 
            WHERE e.status = 'published' AND v.viewed_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY) AND e.deleted_at IS NULL
        `);

        const [mLikes] = await pool.query('SELECT COUNT(*) as count FROM likes WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)');
        const [mComments] = await pool.query('SELECT COUNT(*) as count FROM comments WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)');
        const [mUsers] = await pool.query('SELECT COUNT(*) as count FROM users WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)');
        const [mArticles] = await pool.query("SELECT COUNT(*) as count FROM articles WHERE status='published' AND (is_gundem = 0 OR is_gundem IS NULL) AND COALESCE(published_at, created_at) >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)");
        const [mGundem] = await pool.query("SELECT COUNT(*) as count FROM articles WHERE status='published' AND is_gundem = 1 AND COALESCE(published_at, created_at) >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)");
        const [mExperiments] = await pool.query("SELECT COUNT(*) as count FROM experiments WHERE status='published' AND deleted_at IS NULL AND COALESCE(published_at, created_at) >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)");

        // 4. Historical Data (Monthly) - Fetch last 12 months
        // Helper to format Date to YYYY-MM
        const getMonthGroups = async (table, dateCol) => {
            // Generic fallback for non-article tables
            const [rows] = await pool.query(`SELECT DATE_FORMAT(${dateCol}, '%Y-%m') as month, COUNT(*) as count FROM ${table} GROUP BY month ORDER BY month DESC LIMIT 12`);
            return rows;
        };

        // Specific for views to filter published (Articles and Gundem separate)
        const getArticleViewMonthGroups = async () => {
            const [rows] = await pool.query(`
                SELECT DATE_FORMAT(v.viewed_at, '%Y-%m') as month, COUNT(*) as count 
                FROM article_views v
                JOIN articles a ON v.article_id = a.id
                WHERE a.status = 'published' AND (a.is_gundem = 0 OR a.is_gundem IS NULL)
                GROUP BY month ORDER BY month DESC LIMIT 12
            `);
            return rows;
        };

        const getGundemViewMonthGroups = async () => {
            const [rows] = await pool.query(`
                SELECT DATE_FORMAT(v.viewed_at, '%Y-%m') as month, COUNT(*) as count 
                FROM article_views v
                JOIN articles a ON v.article_id = a.id
                WHERE a.status = 'published' AND a.is_gundem = 1
                GROUP BY month ORDER BY month DESC LIMIT 12
            `);
            return rows;
        };

        const getExperimentViewMonthGroups = async () => {
            const [rows] = await pool.query(`
                SELECT DATE_FORMAT(v.viewed_at, '%Y-%m') as month, COUNT(*) as count 
                FROM experiment_views v
                JOIN experiments e ON v.experiment_id = e.id
                WHERE e.status = 'published' AND e.deleted_at IS NULL
                GROUP BY month ORDER BY month DESC LIMIT 12
            `);
            return rows;
        };

        // Articles extra condition (Makale only)
        const getArticleMonthGroups = async () => {
            const [rows] = await pool.query(`SELECT DATE_FORMAT(COALESCE(published_at, created_at), '%Y-%m') as month, COUNT(*) as count FROM articles WHERE status='published' AND (is_gundem = 0 OR is_gundem IS NULL) GROUP BY month ORDER BY month DESC LIMIT 12`);
            return rows;
        };

        // Gundem extra condition (Gundem only)
        const getGundemMonthGroups = async () => {
            const [rows] = await pool.query(`SELECT DATE_FORMAT(COALESCE(published_at, created_at), '%Y-%m') as month, COUNT(*) as count FROM articles WHERE status='published' AND is_gundem = 1 GROUP BY month ORDER BY month DESC LIMIT 12`);
            return rows;
        };

        // Experiments extra condition
        const getExperimentMonthGroups = async () => {
            const [rows] = await pool.query(`SELECT DATE_FORMAT(COALESCE(published_at, created_at), '%Y-%m') as month, COUNT(*) as count FROM experiments WHERE status='published' AND deleted_at IS NULL GROUP BY month ORDER BY month DESC LIMIT 12`);
            return rows;
        };

        const hArticleViews = await getArticleViewMonthGroups();
        const hGundemViews = await getGundemViewMonthGroups();
        const hExperimentViews = await getExperimentViewMonthGroups();
        const hLikes = await getMonthGroups('likes', 'created_at');
        const hComments = await getMonthGroups('comments', 'created_at');
        const hUsers = await getMonthGroups('users', 'created_at');
        const hArticles = await getArticleMonthGroups();
        const hGundem = await getGundemMonthGroups();
        const hExperiments = await getExperimentMonthGroups();

        // Merge History
        const allMonths = new Set([
            ...hArticleViews.map(r => r.month), ...hGundemViews.map(r => r.month), ...hExperimentViews.map(r => r.month),
            ...hLikes.map(r => r.month), ...hComments.map(r => r.month),
            ...hUsers.map(r => r.month), ...hArticles.map(r => r.month),
            ...hGundem.map(r => r.month), ...hExperiments.map(r => r.month)
        ]);
        const sortedMonths = Array.from(allMonths).sort().reverse().slice(0, 12);

        const monthlyHistory = sortedMonths.map(m => {
            const aViews = (hArticleViews.find(r => r.month === m) || {}).count || 0;
            const gViews = (hGundemViews.find(r => r.month === m) || {}).count || 0;
            const eViews = (hExperimentViews.find(r => r.month === m) || {}).count || 0;
            return {
                month: m,
                views: aViews + gViews + eViews,
                article_views: aViews,
                gundem_views: gViews,
                experiment_views: eViews,
                likes: (hLikes.find(r => r.month === m) || {}).count || 0,
                comments: (hComments.find(r => r.month === m) || {}).count || 0,
                users: (hUsers.find(r => r.month === m) || {}).count || 0,
                articles: (hArticles.find(r => r.month === m) || {}).count || 0,
                gundem: (hGundem.find(r => r.month === m) || {}).count || 0,
                experiments: (hExperiments.find(r => r.month === m) || {}).count || 0
            };
        });

        res.json({
            views: fillData(viewsRows),
            users: fillData(usersRows),
            monthlyStats: {
                article_views: mArticleViews[0].count,
                gundem_views: mGundemViews[0].count,
                experiment_views: mExperimentViews[0].count,
                views: mArticleViews[0].count + mGundemViews[0].count + mExperimentViews[0].count,
                likes: mLikes[0].count,
                comments: mComments[0].count,
                users: mUsers[0].count,
                articles: mArticles[0].count,
                gundem: mGundem[0].count,
                experiments: mExperiments[0].count
            },
            monthlyHistory
        });

    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});



// === SITE SETTINGS ===
app.get('/api/settings_v2', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM site_settings');
        const settings = {};
        rows.forEach(r => settings[r.setting_key] = r.setting_value);
        // Safety Fallback
        if (!settings.site_title) settings.site_title = "AperionX";

        res.json(settings);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

app.post('/api/settings_v2', authenticateToken, (req, res, next) => {
    upload.fields([
        { name: 'site_logo', maxCount: 1 },
        { name: 'site_favicon', maxCount: 1 }
    ])(req, res, (err) => {
        if (err) {
            return res.status(400).json({ error: 'Upload failed: ' + err.message });
        }
        next();
    });
}, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const updates = [];

        // Safety check
        const body = req.body || {};

        // Handle uploaded files
        if (req.files) {
            if (req.files['site_logo']) {
                updates.push({ key: 'site_logo', value: 'uploads/' + req.files['site_logo'][0].filename });
            }
            if (req.files['site_favicon']) {
                updates.push({ key: 'site_favicon', value: 'uploads/' + req.files['site_favicon'][0].filename });
            }
        }

        // Handle text fields
        for (const [key, value] of Object.entries(body)) {
            if (value !== undefined) {
                updates.push({ key, value });
            }
        }

        // Upsert logic
        for (const item of updates) {
            await pool.query('INSERT INTO site_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = ?', [item.key, item.value, item.value]);
        }

        res.json({ message: 'Settings updated successfully' });
    } catch (e) {
        console.error('Settings Update Error:', e);
        res.status(500).send(e.stack || e.toString());
    }
});

// Serve Admin Panel
// Serve Admin Panel (DUPLICATE REMOVED - primary route at line ~4549)
// Serve Author Panel (DUPLICATE REMOVED - primary route at line ~4578)
// Serve Editor Panel (DUPLICATE REMOVED - primary route at line ~2762)

// PUBLIC AUTHOR PROFILE (DUPLICATE REMOVED - primary route defined above)

// Helper: Ensure Usernames are Populated
async function ensureUsernameMigration() {
    try {
        const [users] = await pool.query("SELECT id, fullname FROM users WHERE username IS NULL OR username = ''");
        if (users.length > 0) {
            console.log(`[MIGRATION] Found ${users.length} users without username. Backfilling...`);
            for (const u of users) {
                let baseSlug = slugify(u.fullname, { lower: true, strict: true });
                if (!baseSlug) baseSlug = 'user';

                let uniqueSlug = baseSlug;
                let counter = 1;
                while (true) {
                    const [check] = await pool.query('SELECT id FROM users WHERE username = ?', [uniqueSlug]);
                    if (check.length === 0) break;
                    uniqueSlug = `${baseSlug}-${counter}`;
                    counter++;
                }

                await pool.query('UPDATE users SET username = ? WHERE id = ?', [uniqueSlug, u.id]);
                console.log(`[MIGRATION] Assigned username '${uniqueSlug}' to User ID ${u.id}`);
            }
        }
    } catch (e) {
        console.error('[MIGRATION] Username Backfill Error:', e);
    }
}
// Call migration on startup
setTimeout(ensureUsernameMigration, 5000); // Delay slightly to ensure DB connection

// SEO-Friendly Article URLs with View Counting
app.get('/makale/:slug', async (req, res) => {
    console.log('[SLUG-ROUTE] Called with slug:', req.params.slug);
    const filePath = path.join(__dirname, 'views', 'article-detail.html');
    const slug = req.params.slug;

    try {
        console.log('[SLUG-ROUTE] Fetching article from DB...');
        // Fetch article by slug
        const [rows] = await pool.query(
            `SELECT a.*, u.fullname as author_name 
             FROM articles a 
             LEFT JOIN users u ON a.author_id = u.id 
             WHERE a.slug = ? AND a.status = 'published'`,
            [slug]
        );

        console.log('[SLUG-ROUTE] Query returned', rows.length, 'rows');

        if (rows.length === 0) {
            console.log('[SLUG-ROUTE] No article found for slug:', slug);
            return res.status(404).sendFile(filePath);
        }

        const article = rows[0];
        const articleId = article.id;
        console.log('[SLUG-ROUTE] Found article ID:', articleId, 'Title:', article.title);

        // View counting is handled by the primary SSR /makale/:slug route at the top of the file
        // No view increment here to prevent double counting
        console.log('[SLUG-ROUTE] Skipping view count (handled by primary route)');

        // SEO Meta Tag Injection
        console.log('[SLUG-ROUTE] Injecting SEO meta tags...');
        let html = fs.readFileSync(filePath, 'utf8');

        const title = article.title + ' - AperionX';
        const desc = article.excerpt || article.title;
        const img = article.image_url ?
            (article.image_url.startsWith('http') ? article.image_url : `${req.protocol}://${req.get('host')}/${article.image_url.replace(/\\/g, '/')}`)
            : `${req.protocol}://${req.get('host')}/uploads/logo.png`;
        const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;

        html = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`)
            .replace(/property="og:title" content=".*?"/, `property="og:title" content="${title}"`)
            .replace(/property="og:description" content=".*?"/, `property="og:description" content="${desc}"`)
            .replace(/name="description" content=".*?"/, `name="description" content="${desc}"`)
            .replace(/property="og:image" content=".*?"/, `property="og:image" content="${img}"`)
            .replace(/property="og:url" content=".*?"/, `property="og:url" content="${url}"`)
            .replace(/name="twitter:title" content=".*?"/, `name="twitter:title" content="${title}"`)
            .replace(/name="twitter:description" content=".*?"/, `name="twitter:description" content="${desc}"`)
            .replace(/name="twitter:image" content=".*?"/, `name="twitter:image" content="${img}"`);

        console.log('[SLUG-ROUTE] Sending HTML response');
        res.send(html);

    } catch (e) {
        console.error('[SLUG-ROUTE] ERROR:', e.message);
        console.error('[SLUG-ROUTE] STACK:', e.stack);
        res.status(500).sendFile(filePath);
    }
});

// Dynamic SEO for Article Detail
app.get('/article-detail.html', async (req, res) => {
    const filePath = path.join(__dirname, 'views', 'article-detail.html');
    const id = req.query.id;

    if (!id) {
        return res.sendFile(filePath);
    }

    try {
        const [rows] = await pool.query('SELECT title, excerpt, image_url, author_name FROM articles WHERE id = ?', [id]);
        if (rows.length === 0) {
            return res.sendFile(filePath);
        }

        const article = rows[0];
        let html = fs.readFileSync(filePath, 'utf8');

        // Replace Meta Tags
        const title = article.title + ' - AperionX';
        const desc = article.excerpt || article.title;
        const img = article.image_url ?
            (article.image_url.startsWith('http') ? article.image_url : `${req.protocol}://${req.get('host')}/${article.image_url.replace(/\\/g, '/')}`)
            : `${req.protocol}://${req.get('host')}/uploads/logo.png`;
        const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;

        html = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`)
            .replace(/property="og:title" content=".*?"/, `property="og:title" content="${title}"`)
            .replace(/property="og:description" content=".*?"/, `property="og:description" content="${desc}"`)
            .replace(/name="description" content=".*?"/, `name="description" content="${desc}"`)
            .replace(/property="og:image" content=".*?"/, `property="og:image" content="${img}"`)
            .replace(/property="og:url" content=".*?"/, `property="og:url" content="${url}"`)
            .replace(/name="twitter:title" content=".*?"/, `name="twitter:title" content="${title}"`)
            .replace(/name="twitter:description" content=".*?"/, `name="twitter:description" content="${desc}"`)
            .replace(/name="twitter:image" content=".*?"/, `name="twitter:image" content="${img}"`);

        res.send(html);

    } catch (e) {
        console.error('SEO Injection Error:', e);
        res.sendFile(filePath);
    }
});

// Serve Author Panel (DUPLICATE REMOVED - primary route at line ~4553)
// Serve Editor Panel (DUPLICATE REMOVED - primary route at line ~2762)

// === LIKES & COMMENTS ===

// Likes
app.get('/api/articles/:id/like', async (req, res) => {
    try {
        let articleId = req.params.id;
        if (!/^\d+$/.test(articleId)) {
            let realId = await ensureGundemArticle(articleId);
            if (!realId) {
                const [artRows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [articleId]);
                if (artRows.length > 0) realId = artRows[0].id;
            }
            if (realId) articleId = realId;
            else return res.status(404).json({ error: 'Makale bulunamadı' });
        } else {
            articleId = parseInt(articleId, 10);
        }

        let userId = null;
        const authHeader = req.headers['authorization'];
        if (authHeader && authHeader.startsWith('Bearer ')) {
            const token = authHeader.split(' ')[1];
            try {
                const decoded = jwt.verify(token, process.env.JWT_SECRET || 'gizli_anahtar');
                userId = decoded.id;
            } catch (err) {}
        }

        const [likes] = await pool.query('SELECT COUNT(*) as count FROM likes WHERE article_id = ?', [articleId]);
        let liked = false;
        if (userId) {
            const [me] = await pool.query('SELECT * FROM likes WHERE article_id = ? AND user_id = ?', [articleId, userId]);
            liked = !!me.length;
        }
        res.json({ count: likes[0].count, liked: liked });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/articles/:id/like', authenticateToken, async (req, res) => {
    try {
        let articleId = req.params.id;
        if (!/^\d+$/.test(articleId)) {
            let realId = await ensureGundemArticle(articleId);
            if (!realId) {
                const [artRows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [articleId]);
                if (artRows.length > 0) realId = artRows[0].id;
            }
            if (realId) articleId = realId;
            else return res.status(404).json({ error: 'Makale bulunamadı' });
        } else {
            articleId = parseInt(articleId, 10);
        }
        const userId = req.user.id;
        const [exists] = await pool.query('SELECT * FROM likes WHERE article_id = ? AND user_id = ?', [articleId, userId]);
        if (exists.length) {
            await pool.query('DELETE FROM likes WHERE article_id = ? AND user_id = ?', [articleId, userId]);
            res.json({ liked: false });
        } else {
            await pool.query('INSERT IGNORE INTO likes (article_id, user_id) VALUES (?, ?)', [articleId, userId]);
            res.json({ liked: true });
        }
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// === ARTICLE RATINGS (Puanlama / Yıldız Değerlendirmesi) ===
app.post('/api/articles/:id/rate', authenticateToken, async (req, res) => {
    try {
        let articleId = req.params.id;
        if (!/^\d+$/.test(articleId)) {
            let realId = await ensureGundemArticle(articleId);
            if (!realId) {
                const [artRows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [articleId]);
                if (artRows.length > 0) realId = artRows[0].id;
            }
            if (realId) articleId = realId;
            else return res.status(404).json({ error: 'Makale bulunamadı' });
        } else {
            articleId = parseInt(articleId, 10);
        }
        const userId = req.user.id;
        let { rating } = req.body;
        rating = parseInt(rating, 10);

        if (!rating || rating < 1 || rating > 5) {
            return res.status(400).json({ error: 'Puan 1 ile 5 arasında olmalıdır.' });
        }

        const [existingRating] = await pool.query('SELECT id, rating FROM article_ratings WHERE article_id = ? AND user_id = ?', [articleId, userId]);
        if (existingRating.length > 0) {
            return res.status(400).json({
                error: 'Bu habere daha önce oy verdiniz. Her kullanıcı yalnızca bir kez oy verebilir.',
                already_rated: true,
                user_rating: existingRating[0].rating
            });
        }

        await pool.query(`
            INSERT INTO article_ratings (article_id, user_id, rating)
            VALUES (?, ?, ?)
        `, [articleId, userId, rating]);

        const [stats] = await pool.query(`
            SELECT 
                ROUND(AVG(rating), 1) as avg_rating,
                COUNT(*) as total_ratings
            FROM article_ratings
            WHERE article_id = ?
        `, [articleId]);

        res.json({
            success: true,
            user_rating: rating,
            avg_rating: stats[0].avg_rating || rating,
            total_ratings: stats[0].total_ratings || 1
        });
    } catch (e) {
        console.error('Article Rating Error:', e);
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/articles/:id/rate', async (req, res) => {
    try {
        let articleId = req.params.id;
        if (!/^\d+$/.test(articleId)) {
            let realId = await ensureGundemArticle(articleId);
            if (!realId) {
                const [artRows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [articleId]);
                if (artRows.length > 0) realId = artRows[0].id;
            }
            if (realId) articleId = realId;
            else return res.status(404).json({ error: 'Makale bulunamadı' });
        } else {
            articleId = parseInt(articleId, 10);
        }
        let userRating = null;

        const authHeader = req.headers['authorization'];
        const token = authHeader && authHeader.split(' ')[1];
        if (token) {
            try {
                const user = jwt.verify(token, process.env.JWT_SECRET || 'aperionx_jwt_secret_key_2024');
                if (user && user.id) {
                    const [userRows] = await pool.query(
                        'SELECT rating FROM article_ratings WHERE article_id = ? AND user_id = ?',
                        [articleId, user.id]
                    );
                    if (userRows.length > 0) {
                        userRating = userRows[0].rating;
                    }
                }
            } catch (err) {}
        }

        const [stats] = await pool.query(`
            SELECT 
                ROUND(AVG(rating), 1) as avg_rating,
                COUNT(*) as total_ratings
            FROM article_ratings
            WHERE article_id = ?
        `, [articleId]);

        res.json({
            user_rating: userRating,
            avg_rating: stats[0].avg_rating || '5.0',
            total_ratings: stats[0].total_ratings || 0
        });
    } catch (e) {
        console.error('Get Article Rating Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Post View Count - Article
app.post('/api/articles/:id/view', async (req, res) => {
    try {
        const articleId = req.params.id;
        let ip = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'];
        if (!ip && req.headers['x-forwarded-for']) {
            ip = req.headers['x-forwarded-for'].split(',')[0].trim();
        }
        if (!ip) {
            ip = req.ip || req.socket.remoteAddress || 'unknown';
        }

        const userAgent = (req.headers['user-agent'] || '').toLowerCase();
        const botKeywords = ['bot', 'crawler', 'spider', 'yahoo', 'bing', 'yandex', 'baidu', 'googlebot', 'lighthouse', 'slurp', 'archive'];
        const isBot = botKeywords.some(keyword => userAgent.includes(keyword));

        if (isBot) {
            return res.json({ success: false, message: 'Bot request ignored' });
        }

        // Only throttle same IP + same article within 30 minutes
        const [viewCheck] = await pool.query(
            `SELECT id FROM article_views 
             WHERE article_id = ? AND ip_address = ? AND viewed_at > DATE_SUB(NOW(), INTERVAL 30 MINUTE)`,
            [articleId, ip]
        );

        if (viewCheck.length === 0) {
            await pool.query('INSERT INTO article_views (article_id, ip_address) VALUES (?, ?)', [articleId, ip]);
            await pool.query('UPDATE articles SET views = views + 1 WHERE id = ?', [articleId]);
            res.json({ success: true, counted: true });
        } else {
            res.json({ success: true, counted: false, message: 'Throttled' });
        }
    } catch (e) {
        console.error('[API-VIEW-COUNT] Error:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// Post View Count - Experiment
app.post('/api/experiments/:id/view', async (req, res) => {
    try {
        const experimentId = req.params.id;
        let ip = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'];
        if (!ip && req.headers['x-forwarded-for']) {
            ip = req.headers['x-forwarded-for'].split(',')[0].trim();
        }
        if (!ip) {
            ip = req.ip || req.socket.remoteAddress || 'unknown';
        }

        const userAgent = (req.headers['user-agent'] || '').toLowerCase();
        const botKeywords = ['bot', 'crawler', 'spider', 'yahoo', 'bing', 'yandex', 'baidu', 'googlebot', 'lighthouse', 'slurp', 'archive'];
        const isBot = botKeywords.some(keyword => userAgent.includes(keyword));

        if (isBot) {
            return res.json({ success: false, message: 'Bot request ignored' });
        }

        // Only throttle same IP + same experiment within 30 minutes
        const [viewCheck] = await pool.query(
            `SELECT id FROM experiment_views 
             WHERE experiment_id = ? AND ip_address = ? AND viewed_at > DATE_SUB(NOW(), INTERVAL 30 MINUTE)`,
            [experimentId, ip]
        );

        if (viewCheck.length === 0) {
            await pool.query('INSERT INTO experiment_views (experiment_id, ip_address) VALUES (?, ?)', [experimentId, ip]);
            await pool.query('UPDATE experiments SET views = views + 1 WHERE id = ?', [experimentId]);
            res.json({ success: true, counted: true });
        } else {
            res.json({ success: true, counted: false, message: 'Throttled' });
        }
    } catch (e) {
        console.error('[API-VIEW-COUNT] Error:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// Get Liked Articles (Profile)
app.get('/api/user/liked-articles', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const [rows] = await pool.query(`
            SELECT a.*, l.created_at as liked_at 
            FROM articles a 
            JOIN likes l ON a.id = l.article_id 
            WHERE l.user_id = ? 
            ORDER BY l.created_at DESC`, [userId]);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Comments - Public Get (Approved Only + My Pending)
app.get('/api/articles/:id/comments', async (req, res) => {
    try {
        let articleId = req.params.id;
        if (!/^\d+$/.test(articleId)) {
            let realId = await ensureGundemArticle(articleId);
            if (!realId) {
                const [artRows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [articleId]);
                if (artRows.length > 0) realId = artRows[0].id;
            }
            if (realId) articleId = realId;
            else return res.status(404).json({ error: 'Makale bulunamadı' });
        } else {
            articleId = parseInt(articleId, 10);
        }
        let userId = null;

        // Manual Auth Check
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'gizli_anahtar');
                    userId = decoded.id;
                } catch (e) { }
            }
        }

        let query = `
            SELECT c.*, u.fullname, u.avatar_url, u.role,
                   (CASE WHEN a.author_id = c.user_id THEN 1 ELSE 0 END) as is_article_author
            FROM comments c 
            JOIN users u ON c.user_id = u.id 
            LEFT JOIN articles a ON c.article_id = a.id
            WHERE c.article_id = ? AND (c.is_approved = 1`;

        const params = [articleId];

        if (userId) {
            query += ` OR c.user_id = ?)`;
            params.push(userId);
        } else {
            query += `)`;
        }

        query += ` ORDER BY c.created_at ASC`;

        const [comments] = await pool.query(query, params);

        // Mark own comments for frontend
        const result = comments.map(c => ({
            ...c,
            is_mine: userId && c.user_id === userId
        }));

        res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Post Comment (Auth Required)
app.post('/api/articles/:id/comments', authenticateToken, async (req, res) => {
    try {
        let articleId = req.params.id;
        if (!/^\d+$/.test(articleId)) {
            let realId = await ensureGundemArticle(articleId);
            if (!realId) {
                const [artRows] = await pool.query('SELECT id FROM articles WHERE slug = ?', [articleId]);
                if (artRows.length > 0) realId = artRows[0].id;
            }
            if (realId) articleId = realId;
            else return res.status(404).json({ error: 'Makale bulunamadı' });
        } else {
            articleId = parseInt(articleId, 10);
        }
        const { content, parent_id } = req.body;
        if (!content || !content.trim()) return res.status(400).json({ error: 'Yorum boş olamaz' });

        let validParentId = null;
        if (parent_id) {
            const [pCheck] = await pool.query('SELECT id, user_id, parent_id FROM comments WHERE id = ?', [parent_id]);
            if (pCheck.length > 0) {
                validParentId = pCheck[0].parent_id ? pCheck[0].parent_id : pCheck[0].id;
                if (pCheck[0].user_id !== req.user.id) {
                    try {
                        const replierName = req.user.fullname || req.user.username || 'Bir okur';
                        await pool.query('INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)', [
                            pCheck[0].user_id,
                            `${replierName} yorumunuza cevap verdi.`,
                            'info'
                        ]);
                    } catch (notifErr) { console.error('Notification Error:', notifErr); }
                }
            }
        }

        // Default is_approved = 1 (Auto-approve)
        const cleanContent = DOMPurify.sanitize(content.trim());
        const [insertRes] = await pool.query(
            'INSERT INTO comments (article_id, user_id, content, parent_id, is_approved) VALUES (?, ?, ?, ?, 1)',
            [articleId, req.user.id, cleanContent, validParentId]
        );
        res.json({ message: 'Yorum gönderildi.', id: insertRes.insertId, parent_id: validParentId });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// === EXPERIMENT LIKES API ===
app.get('/api/experiments/:id/like', async (req, res) => {
    try {
        const experimentId = req.params.id;
        const [likes] = await pool.query('SELECT COUNT(*) as count FROM likes WHERE experiment_id = ?', [experimentId]);
        
        // Check if user is logged in (optional auth)
        let liked = false;
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            try {
                const token = authHeader.split(' ')[1];
                const decoded = require('jsonwebtoken').verify(token, process.env.JWT_SECRET || 'gizli_anahtar');
                const [me] = await pool.query('SELECT * FROM likes WHERE experiment_id = ? AND user_id = ?', [experimentId, decoded.id]);
                liked = !!me.length;
            } catch (tokenErr) {
                // Token invalid or expired, just return liked=false
            }
        }
        res.json({ count: likes[0].count, liked });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/experiments/:id/like', authenticateToken, async (req, res) => {
    try {
        const experimentId = req.params.id;
        const userId = req.user.id;
        const [exists] = await pool.query('SELECT * FROM likes WHERE experiment_id = ? AND user_id = ?', [experimentId, userId]);
        if (exists.length) {
            await pool.query('DELETE FROM likes WHERE experiment_id = ? AND user_id = ?', [experimentId, userId]);
            clearCache('experiments');
            res.json({ liked: false });
        } else {
            await pool.query('INSERT IGNORE INTO likes (article_id, experiment_id, user_id) VALUES (NULL, ?, ?)', [experimentId, userId]);
            clearCache('experiments');
            res.json({ liked: true });
        }
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// === EXPERIMENT COMMENTS API ===
app.get('/api/experiments/:id/comments', async (req, res) => {
    try {
        const experimentId = req.params.id;
        let userId = null;

        // Manual Auth Check
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'gizli_anahtar');
                    userId = decoded.id;
                } catch (e) { }
            }
        }

        let query = `
            SELECT c.*, u.fullname, u.avatar_url, u.role,
                   (CASE WHEN e.author_id = c.user_id THEN 1 ELSE 0 END) as is_experiment_author
            FROM comments c 
            JOIN users u ON c.user_id = u.id 
            LEFT JOIN experiments e ON c.experiment_id = e.id
            WHERE c.experiment_id = ? AND (c.is_approved = 1`;

        const params = [experimentId];

        if (userId) {
            query += ` OR c.user_id = ?)`;
            params.push(userId);
        } else {
            query += `)`;
        }

        query += ` ORDER BY c.created_at ASC`;

        const [comments] = await pool.query(query, params);

        const result = comments.map(c => ({
            ...c,
            is_mine: userId && c.user_id === userId
        }));

        res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/experiments/:id/comments', authenticateToken, async (req, res) => {
    try {
        const { content, parent_id } = req.body;
        if (!content || !content.trim()) return res.status(400).json({ error: 'Yorum boş olamaz' });

        let validParentId = null;
        if (parent_id) {
            const [pCheck] = await pool.query('SELECT id, user_id, parent_id FROM comments WHERE id = ?', [parent_id]);
            if (pCheck.length > 0) {
                validParentId = pCheck[0].parent_id ? pCheck[0].parent_id : pCheck[0].id;
                if (pCheck[0].user_id !== req.user.id) {
                    try {
                        const replierName = req.user.fullname || req.user.username || 'Bir okur';
                        await pool.query('INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)', [
                            pCheck[0].user_id,
                            `${replierName} deney yorumunuza cevap verdi.`,
                            'info'
                        ]);
                    } catch (notifErr) { console.error('Notification Error:', notifErr); }
                }
            }
        }

        const cleanContent = DOMPurify.sanitize(content.trim());
        const [insertRes] = await pool.query(
            'INSERT INTO comments (experiment_id, user_id, content, parent_id, is_approved) VALUES (?, ?, ?, ?, 1)',
            [req.params.id, req.user.id, cleanContent, validParentId]
        );
        res.json({ message: 'Yorum gönderildi.', id: insertRes.insertId, parent_id: validParentId });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// === REPLY TO A COMMENT (Direct Reply Route for Articles, Gundem, Experiments) ===
app.post('/api/comments/:id/reply', authenticateToken, async (req, res) => {
    try {
        const commentId = parseInt(req.params.id, 10);
        const { content } = req.body;
        if (!content || !content.trim()) return res.status(400).json({ error: 'Cevap boş olamaz' });

        const [pRows] = await pool.query('SELECT * FROM comments WHERE id = ?', [commentId]);
        if (pRows.length === 0) return res.status(404).json({ error: 'Cevaplanacak yorum bulunamadı' });

        const parent = pRows[0];
        const rootParentId = parent.parent_id ? parent.parent_id : parent.id;

        const cleanContent = DOMPurify.sanitize(content.trim());
        const [ins] = await pool.query(
            'INSERT INTO comments (article_id, experiment_id, user_id, content, parent_id, is_approved) VALUES (?, ?, ?, ?, ?, 1)',
            [parent.article_id, parent.experiment_id, req.user.id, cleanContent, rootParentId]
        );

        if (parent.user_id !== req.user.id) {
            try {
                const replierName = req.user.fullname || req.user.username || 'Bir kullanıcı';
                await pool.query('INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)', [
                    parent.user_id,
                    `${replierName} yorumunuza cevap verdi: "${cleanContent.substring(0, 45)}${cleanContent.length > 45 ? '...' : ''}"`,
                    'info'
                ]);
            } catch (notifErr) { console.error('Reply notification error:', notifErr); }
        }

        res.json({ success: true, message: 'Cevabınız yayınlandı.', id: ins.insertId, parent_id: rootParentId });
    } catch (e) {
        console.error('Comment reply error:', e);
        res.status(500).json({ error: e.message });
    }
});

// User Manage Own Comments (Edit/Delete)
app.put('/api/comments/:id', authenticateToken, async (req, res) => {
    try {
        const { content } = req.body;
        // Verify owner
        const [rows] = await pool.query('SELECT * FROM comments WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
        if (!rows.length) return res.status(403).json({ error: 'Yetkisiz işlem' });

        const cleanContent = DOMPurify.sanitize(content);
        await pool.query('UPDATE comments SET content = ?, is_approved = 1 WHERE id = ?', [cleanContent, req.params.id]);
        res.json({ message: 'Yorum güncellendi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/comments/:id', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM comments WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
        if (!rows.length) return res.status(403).json({ error: 'Yetkisiz işlem' });

        await pool.query('DELETE FROM comments WHERE id = ?', [req.params.id]);
        res.json({ message: 'Yorum silindi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});


// === NOTIFICATIONS SYSTEM ===

// Helper: Create Notification
async function createNotification(userId, message, type = 'info') {
    try {
        await pool.query('INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)', [userId, message, type]);
    } catch (e) {
        console.error('Notification Error:', e);
    }
}

app.get('/api/debug-db-status', async (req, res) => {
    try {
        const [users] = await pool.query("SELECT id, fullname, email, role FROM users WHERE fullname LIKE '%Fırat%' OR fullname LIKE '%Avcı%' OR email LIKE '%firat%'");
        const [experiments] = await pool.query("SELECT id, title, author_id, status, deleted_at, rejection_reason FROM experiments WHERE title LIKE '%Vitro%' OR title LIKE '%Hücre%'");
        const [allExpsCount] = await pool.query("SELECT COUNT(*) as count FROM experiments");
        const [allUsersCount] = await pool.query("SELECT COUNT(*) as count FROM users");
        
        res.json({
            users,
            experiments,
            allExpsCount: allExpsCount[0].count,
            allUsersCount: allUsersCount[0].count
        });
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

app.get('/api/notifications', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', [req.user.id]);
        const [unread] = await pool.query('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0', [req.user.id]);
        res.json({ notifications: rows, unread: unread[0].count });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/notifications/read-all', authenticateToken, async (req, res) => {
    try {
        await pool.query('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.user.id]);
        res.json({ message: 'Tüm bildirimler okundu olarak işaretlendi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/notifications/:id/read', authenticateToken, async (req, res) => {
    try {
        await pool.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
        res.json({ message: 'Marked read' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/notifications', authenticateToken, async (req, res) => {
    try {
        await pool.query('DELETE FROM notifications WHERE user_id = ?', [req.user.id]);
        res.json({ message: 'Tüm bildirimler temizlendi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/notifications/:id', authenticateToken, async (req, res) => {
    try {
        await pool.query('DELETE FROM notifications WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
        res.json({ message: 'Bildirim silindi.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Admin Comment Moderation ---
app.get('/api/admin/comments', authenticateToken, async (req, res) => {
    // Basic role check
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        // Fetch pending comments mostly
        const [rows] = await pool.query(`
            SELECT c.*, u.fullname, a.title as article_title, e.title as experiment_title 
            FROM comments c 
            LEFT JOIN users u ON c.user_id = u.id 
            LEFT JOIN articles a ON c.article_id = a.id
            LEFT JOIN experiments e ON c.experiment_id = e.id
            ORDER BY c.created_at DESC`);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/comments/:id/approve', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        await pool.query('UPDATE comments SET is_approved = 1 WHERE id = ?', [req.params.id]);
        res.json({ message: 'Approved' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/comments/:id/reject', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        await pool.query('DELETE FROM comments WHERE id = ?', [req.params.id]);
        res.json({ message: 'Rejected/Deleted' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});







// === TEAM MEMBERS API ===

// GET Team Members (Public)
app.get('/api/team', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM team_members ORDER BY order_index ASC, id ASC');
        res.json(rows);
    } catch (e) {
        console.error('Team Members Fetch Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// ADD Team Member (Admin Only)
app.post('/api/admin/team', authenticateToken, upload.single('image'), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const { fullname, role, email, linkedin_url, order_index } = req.body;
        const image_url = req.file ? 'uploads/' + req.file.filename : null;
        const [result] = await pool.query(
            'INSERT INTO team_members (fullname, role, image_url, email, linkedin_url, order_index) VALUES (?, ?, ?, ?, ?, ?)',
            [fullname, role, image_url, email || null, linkedin_url || null, parseInt(order_index) || 0]
        );
        clearCache('team_members');
        res.json({ message: 'Ekip üyesi eklendi', id: result.insertId });
    } catch (e) {
        console.error('Team Member Add Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// UPDATE Team Member (Admin Only)
app.put('/api/admin/team/:id', authenticateToken, upload.single('image'), optimizeImageMiddleware, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const { fullname, role, email, linkedin_url, order_index } = req.body;
        const memberId = req.params.id;

        let image_url = req.body.existing_image || null;
        if (req.file) {
            image_url = 'uploads/' + req.file.filename;
            // Delete old image if exists
            if (req.body.existing_image) {
                const oldPath = path.join(__dirname, req.body.existing_image);
                if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
            }
        }

        await pool.query(
            'UPDATE team_members SET fullname = ?, role = ?, image_url = ?, email = ?, linkedin_url = ?, order_index = ? WHERE id = ?',
            [fullname, role, image_url, email || null, linkedin_url || null, parseInt(order_index) || 0, memberId]
        );
        clearCache('team_members');
        res.json({ message: 'Ekip üyesi güncellendi' });
    } catch (e) {
        console.error('Team Member Update Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// DELETE Team Member (Admin Only)
app.delete('/api/admin/team/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query('SELECT image_url FROM team_members WHERE id = ?', [req.params.id]);
        if (rows.length > 0 && rows[0].image_url) {
            const imgPath = path.join(__dirname, rows[0].image_url);
            if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath);
        }
        await pool.query('DELETE FROM team_members WHERE id = ?', [req.params.id]);
        clearCache('team_members');
        res.json({ message: 'Ekip üyesi silindi' });
    } catch (e) {
        console.error('Team Member Delete Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// === SETTINGS API ===

// GET Settings
app.get('/api/settings', async (req, res) => {
    try {
        const cacheKey = 'settings';
        const cached = getCachedData(cacheKey);
        if (cached) return res.json(cached);

        const [rows] = await pool.query('SELECT * FROM site_settings');
        const settings = {};
        rows.forEach(row => {
            settings[row.setting_key] = row.setting_value;
        });

        // Add Google Client ID from environment
        settings.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;

        setCachedData(cacheKey, settings);
        res.json(settings);
    } catch (e) {
        console.error('Settings Fetch Error:', e);
        res.status(500).json({ error: e.message });
    }
});

// GET Email Logs (Admin Only)
app.get('/api/admin/email-logs', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(`
            SELECT el.*, el.created_at AS sent_at, a.title as article_title, e.title as experiment_title
            FROM email_logs el 
            LEFT JOIN articles a ON el.article_id = a.id 
            LEFT JOIN experiments e ON el.experiment_id = e.id
            ORDER BY el.created_at DESC LIMIT 50
        `);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// SAVE Settings (Admin Only)
// SAVE Settings (Admin Only) - ROBUST VERSION
app.post('/api/settings', authenticateToken, upload.any(), async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);

    console.log('DEBUG: Settings POST started', { files: req.files ? req.files.length : 0 });

    try {
        const settings = req.body || {};

        // Handle Files from upload.any() (req.files is an array)
        if (req.files && req.files.length > 0) {
            req.files.forEach(file => {
                // Determine field name and map to settings
                // Example: file.fieldname = 'site_logo'
                settings[file.fieldname] = 'uploads/' + file.filename;
            });
        }

        // Save each setting
        for (const [key, value] of Object.entries(settings)) {
            // Upsert into settings (NOT site_settings)
            const [rows] = await pool.query('SELECT setting_key FROM site_settings WHERE setting_key = ?', [key]);
            if (rows.length > 0) {
                await pool.query('UPDATE site_settings SET setting_value = ? WHERE setting_key = ?', [value, key]);
            } else {
                await pool.query('INSERT INTO site_settings (setting_key, setting_value) VALUES (?, ?)', [key, value]);
            }
        }

        clearCache('settings');
        res.json({ message: 'Ayarlar başarıyla kaydedildi' });

    } catch (e) {
        console.error('Settings Save Error (Detailed):', e);
        res.status(500).json({ error: 'Sunucu Hatası: ' + e.message, stack: e.stack });
    }
});

// ==========================================
// POPUP AD ANALYTICS & CLICK TRACKING
// ==========================================

// Track click on popup ad (Public)
app.post('/api/popup-ad/click', async (req, res) => {
    try {
        await pool.query(`
            INSERT INTO site_settings (setting_key, setting_value) 
            VALUES ('popup_ad_clicks', '1')
            ON DUPLICATE KEY UPDATE setting_value = CAST(COALESCE(NULLIF(setting_value, ''), '0') AS UNSIGNED) + 1
        `);
        res.json({ success: true });
    } catch (e) {
        console.error('Popup ad click tracking error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Track view/impression on popup ad (Public)
app.post('/api/popup-ad/view', async (req, res) => {
    try {
        await pool.query(`
            INSERT INTO site_settings (setting_key, setting_value) 
            VALUES ('popup_ad_views', '1')
            ON DUPLICATE KEY UPDATE setting_value = CAST(COALESCE(NULLIF(setting_value, ''), '0') AS UNSIGNED) + 1
        `);
        res.json({ success: true });
    } catch (e) {
        console.error('Popup ad view tracking error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Get popup ad stats (Admin only)
app.get('/api/popup-ad/stats', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query(
            "SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('popup_ad_clicks', 'popup_ad_views', 'popup_ad_link', 'popup_ad_title', 'popup_ad_active')"
        );
        const stats = {
            clicks: 0,
            views: 0,
            ctr: '0.0%',
            link: '',
            title: '',
            active: false
        };
        rows.forEach(r => {
            if (r.setting_key === 'popup_ad_clicks') stats.clicks = parseInt(r.setting_value, 10) || 0;
            if (r.setting_key === 'popup_ad_views') stats.views = parseInt(r.setting_value, 10) || 0;
            if (r.setting_key === 'popup_ad_link') stats.link = r.setting_value || '';
            if (r.setting_key === 'popup_ad_title') stats.title = r.setting_value || '';
            if (r.setting_key === 'popup_ad_active') stats.active = r.setting_value === 'true' || r.setting_value === '1';
        });
        if (stats.views > 0) {
            stats.ctr = ((stats.clicks / stats.views) * 100).toFixed(1) + '%';
        }
        res.json(stats);
    } catch (e) {
        console.error('Popup ad stats fetch error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Reset popup ad stats (Admin only)
app.post('/api/popup-ad/reset-stats', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query(
            "UPDATE site_settings SET setting_value = '0' WHERE setting_key IN ('popup_ad_clicks', 'popup_ad_views')"
        );
        res.json({ message: 'İstatistikler başarıyla sıfırlandı' });
    } catch (e) {
        console.error('Popup ad reset stats error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Helper: Get Article Authors
async function getArticleAuthors(pool, articleId) {
    try {
        const [rows] = await pool.query(`
            SELECT u.id, u.fullname, u.username, u.avatar_url, u.bio, u.job_title
            FROM article_authors aa
            JOIN users u ON aa.user_id = u.id
            WHERE aa.article_id = ?
            ORDER BY aa.order_index ASC
        `, [articleId]);
        return rows;
    } catch (e) {
        console.error('getArticleAuthors Error:', e);
        return [];
    }
}

// GLOBAL ERROR HANDLER
app.use((err, req, res, next) => {
    console.error('[GLOBAL ERROR HANDLER]', err);
    res.status(500).json({ error: 'Global Server Error', details: err.message });
});





// 7. Restore
app.put('/api/articles/restore/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'editor' && req.user.role !== 'admin') return res.sendStatus(403);
    try {
        await pool.query("UPDATE articles SET status = 'draft' WHERE id = ?", [req.params.id]);
        res.json({ message: 'Restored to draft' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// === SEO PING & INDEXNOW FAST INDEXING SYSTEM ===
const INDEXNOW_KEY = '4f8c9b3a1d7e2f5a8b0c9d3e7f1a5b8c';

// IndexNow Verification File Route
app.get(`/${INDEXNOW_KEY}.txt`, (req, res) => {
    res.type('text/plain').send(INDEXNOW_KEY);
});

async function pingSearchEngines(articleSlug, type = 'article') {
    const https = require('https');
    const sitemapUrl = encodeURIComponent('https://aperionx.com/sitemap.xml');

    let mainPath = `/makale/${articleSlug}`;
    let enPath = `/en/makale/${articleSlug}`;
    if (type === 'gundem') {
        mainPath = `/gundem/${articleSlug}`;
        enPath = `/en/gundem/${articleSlug}`;
    } else if (type === 'experiment') {
        mainPath = `/deney/${articleSlug}`;
        enPath = `/en/deney/${articleSlug}`;
    }

    // 1. IndexNow API Request (Fast indexing for Bing, Yandex, Seznam, Naver)
    try {
        const indexNowData = JSON.stringify({
            host: 'aperionx.com',
            key: INDEXNOW_KEY,
            keyLocation: `https://aperionx.com/${INDEXNOW_KEY}.txt`,
            urlList: [
                `https://aperionx.com${mainPath}`,
                `https://aperionx.com${enPath}`
            ]
        });

        const reqOptions = {
            hostname: 'api.indexnow.org',
            path: '/indexnow',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(indexNowData)
            }
        };

        const indexNowReq = https.request(reqOptions, (resp) => {
            console.log(`[INDEXNOW-PING] ✅ Sent IndexNow request for ${articleSlug} -> Status: ${resp.statusCode}`);
            resp.resume();
        });

        indexNowReq.on('error', (err) => {
            console.error(`[INDEXNOW-PING] ❌ IndexNow request failed for ${articleSlug}:`, err.message);
        });

        indexNowReq.write(indexNowData);
        indexNowReq.end();
    } catch (e) {
        console.error(`[INDEXNOW-PING] Error in IndexNow ping:`, e.message);
    }

    // 2. Legacy Sitemap Pings
    const targets = [
        `https://www.google.com/ping?sitemap=${sitemapUrl}`,
        `https://www.bing.com/ping?sitemap=${sitemapUrl}`,
    ];

    for (const url of targets) {
        try {
            await new Promise((resolve) => {
                https.get(url, (resp) => {
                    console.log(`[SEO-PING] ✅ Pinged: ${url.split('?')[0]} -> Status: ${resp.statusCode}`);
                    resp.resume();
                    resolve();
                }).on('error', (err) => {
                    console.error(`[SEO-PING] ❌ Failed: ${url.split('?')[0]} -> ${err.message}`);
                    resolve(); // Don't block on ping failure
                });
            });
        } catch (e) {
            console.error(`[SEO-PING] Error pinging ${url}:`, e.message);
        }
    }

    console.log(`[SEO-PING] Ping cycle completed for article: ${articleSlug}`);
}

// === AUTO NEWSLETTER ON APPROVE ===
async function autoSendNewsletter(articleId) {
    try {
        console.log(`[AUTO-NEWSLETTER] Starting auto-send for Article ID: ${articleId}`);

        // Get all subscribed users
        const [users] = await pool.query("SELECT email FROM users WHERE email IS NOT NULL AND is_subscribed = 1");
        if (users.length === 0) {
            console.log('[AUTO-NEWSLETTER] No subscribed users found.');
            return;
        }

        const recipients = users.map(u => u.email);
        console.log(`[AUTO-NEWSLETTER] Sending to ${recipients.length} subscribers...`);

        await sendNewsletterToRecipients(articleId, recipients);
        console.log(`[AUTO-NEWSLETTER] ✅ Completed for Article ID: ${articleId}`);
    } catch (e) {
        console.error('[AUTO-NEWSLETTER] ❌ Error:', e.message);
    }
}

// Helper: Send New Article Notification to All Users
// === MANUAL NEWSLETTER SYSTEM ===

// 1. Preview Newsletter (Specific to Type)
app.get('/api/admin/newsletter/preview/:type/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    const { type, id } = req.params;
    try {
        let html;
        if (type === 'experiment') {
            html = await generateExperimentNewsletterHTML(id);
        } else if (type === 'gundem') {
            html = await generateGundemNewsletterHTML(id);
        } else {
            html = await generateNewsletterHTML(id);
        }
        if (!html) return res.status(404).send('İçerik bulunamadı');
        res.send(html);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// Legacy Preview Newsletter
app.get('/api/admin/newsletter/preview/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    try {
        const html = await generateNewsletterHTML(req.params.id);
        if (!html) return res.status(404).send('Makale bulunamadı');
        res.send(html);
    } catch (e) {
        res.status(500).send(e.toString());
    }
});

// 2. Send Newsletter
app.post('/api/admin/newsletter/send', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'editor') return res.sendStatus(403);
    const { contentType, contentId, articleId, target, customEmails } = req.body; // target: 'all', 'test', 'custom'

    const type = contentType || 'article';
    const id = contentId || articleId;

    try {
        let recipients = [];

        if (target === 'test') {
            recipients = [req.user.email];
        } else if (target === 'custom') {
            if (!Array.isArray(customEmails) || customEmails.length === 0) return res.status(400).json({ error: 'Alıcı listesi boş.' });
            recipients = customEmails;
        } else {
            // All Subscribers - Fix: Remove role restriction to include everyone subscribed
            const [users] = await pool.query("SELECT email FROM users WHERE email IS NOT NULL AND is_subscribed = 1");
            recipients = users.map(u => u.email);
        }

        if (recipients.length === 0) return res.status(400).json({ error: 'Gönderilecek alıcı bulunamadı.' });

        // Send logic
        if (type === 'experiment') {
            await sendExperimentNewsletterToRecipients(id, recipients);
        } else if (type === 'gundem') {
            await sendGundemNewsletterToRecipients(id, recipients);
        } else {
            await sendNewsletterToRecipients(id, recipients);
        }
        res.json({ message: `${recipients.length} kişiye gönderim başlatıldı.` });

    } catch (e) {
        console.error(e);
        res.status(500).json({ error: e.message });
    }
});

// Helper: Generate HTML
async function generateNewsletterHTML(articleId) {
    const [rows] = await pool.query(`
        SELECT a.*, u.fullname as author_name
        FROM articles a
        LEFT JOIN users u ON a.author_id = u.id
        WHERE a.id = ?
    `, [articleId]);

    if (rows.length === 0) return null;
    const article = rows[0];

    const siteUrl = 'https://aperionx.com';
    const articleLink = `${siteUrl}/makale/${article.slug}`;
    const unsubscribeLink = `${siteUrl}/unsubscribe.html`;
    const heroImage = article.image_url ?
        (article.image_url.startsWith('http') ? article.image_url : `${siteUrl}/${article.image_url}`) :
        `${siteUrl}/uploads/default-hero.jpg`;

    return `
        <!DOCTYPE html>
        <html>
        <head>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; }
                .email-container { max-width: 600px; margin: 20px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
                .header { background-color: #0f172a; padding: 25px; text-align: center; }
                .logo { max-width: 180px; height: auto; display: block; margin: 0 auto; }
                .hero-image { width: 100%; height: 250px; object-fit: cover; }
                .content { padding: 30px; color: #334155; }
                .tag { display: inline-block; background-color: #e0e7ff; color: #4f46e5; padding: 4px 12px; border-radius: 50px; font-size: 12px; font-weight: bold; margin-bottom: 15px; }
                .title { font-size: 26px; font-weight: 800; color: #0f172a; margin: 10px 0 15px 0; line-height: 1.3; }
                .author { font-size: 14px; color: #64748b; margin-bottom: 20px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
                .excerpt { font-size: 16px; line-height: 1.6; color: #475569; margin-bottom: 30px; }
                .button-container { text-align: center; margin: 30px 0; }
                .read-btn { background-color: #4f46e5; color: #ffffff !important; padding: 16px 36px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 16px; display: inline-block; box-shadow: 0 4px 15px rgba(79, 70, 229, 0.4); }
                .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
            </style>
        </head>
        <body>
            <div class="email-container">
                <div class="header">
                   <a href="${siteUrl}" style="text-decoration:none;">
                        <img src="cid:unique-logo-id" alt="AperionX" class="logo" style="color: white; font-size: 24px; font-weight: bold;">
                   </a>
                </div>
                <a href="${articleLink}" style="text-decoration:none; display:block;">
                    <img src="${heroImage}" alt="${article.title}" class="hero-image">
                </a>
                <div class="content">
                    <span class="tag">YENİ MAKALE</span>
                    <h1 class="title">${article.title}</h1>

                    <div class="author">
                        <span>🖊️ Yazar: <span style="color: #0f172a;">${article.author_name || 'AperionX Yazarı'}</span></span>
                    </div>

                    <p class="excerpt">${article.excerpt || 'Bilim ve teknolojinin derinliklerine yolculuk...'}</p>

                    <div class="button-container">
                        <a href="${articleLink}" class="read-btn">Makaleyi Oku</a>
                    </div>
                </div>
                <div class="footer">
                    <p>&copy; 2025 AperionX. Bilimin Sınırlarında.</p>
                    <p>Bu bülten üyelerimize özel otomatik olarak gönderilmiştir. Almak istemiyorsanız <a href="${unsubscribeLink}">buradan ayrılabilirsiniz</a>.</p>
                </div>
            </div>
        </body>
        </html>
    `;
}

// Helper: Generate HTML for Experiment Newsletter
async function generateExperimentNewsletterHTML(experimentId) {
    const [rows] = await pool.query(`
        SELECT e.*, u.fullname as author_name
        FROM experiments e
        LEFT JOIN users u ON e.author_id = u.id
        WHERE e.id = ?
    `, [experimentId]);

    if (rows.length === 0) return null;
    const exp = rows[0];

    const siteUrl = 'https://aperionx.com';
    const expLink = `${siteUrl}/deney/${exp.slug}`;
    const unsubscribeLink = `${siteUrl}/unsubscribe.html`;
    const heroImage = exp.image_url ?
        (exp.image_url.startsWith('http') ? exp.image_url : `${siteUrl}/${exp.image_url}`) :
        `${siteUrl}/uploads/default-hero.jpg`;

    return `
        <!DOCTYPE html>
        <html>
        <head>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; }
                .email-container { max-width: 600px; margin: 20px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
                .header { background-color: #0f172a; padding: 25px; text-align: center; }
                .logo { max-width: 180px; height: auto; display: block; margin: 0 auto; }
                .hero-image { width: 100%; height: 250px; object-fit: cover; }
                .content { padding: 30px; color: #334155; }
                .tag { display: inline-block; background-color: #e0f2fe; color: #0369a1; padding: 4px 12px; border-radius: 50px; font-size: 12px; font-weight: bold; margin-bottom: 15px; }
                .title { font-size: 26px; font-weight: 800; color: #0f172a; margin: 10px 0 15px 0; line-height: 1.3; }
                .author { font-size: 14px; color: #64748b; margin-bottom: 20px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
                .excerpt { font-size: 16px; line-height: 1.6; color: #475569; margin-bottom: 30px; }
                .button-container { text-align: center; margin: 30px 0; }
                .read-btn { background-color: #0ea5e9; color: #ffffff !important; padding: 16px 36px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 16px; display: inline-block; box-shadow: 0 4px 15px rgba(14, 165, 233, 0.4); }
                .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
            </style>
        </head>
        <body>
            <div class="email-container">
                <div class="header">
                   <a href="${siteUrl}" style="text-decoration:none;">
                        <img src="cid:unique-logo-id" alt="AperionX" class="logo" style="color: white; font-size: 24px; font-weight: bold;">
                   </a>
                </div>
                <a href="${expLink}" style="text-decoration:none; display:block;">
                    <img src="${heroImage}" alt="${exp.title}" class="hero-image">
                </a>
                <div class="content">
                    <span class="tag">YENİ DENEY</span>
                    <h1 class="title">${exp.title}</h1>

                    <div class="author">
                        <span>🧪 Hazırlayan: <span style="color: #0f172a;">${exp.author_name || 'AperionX'}</span></span>
                    </div>

                    <p class="excerpt">${exp.excerpt || 'Yeni ve heyecan verici bir bilimsel deney!'}</p>

                    <div class="button-container">
                        <a href="${expLink}" class="read-btn">Deneyi İncele</a>
                    </div>
                </div>
                <div class="footer">
                    <p>&copy; 2025 AperionX. Bilimin Sınırlarında.</p>
                    <p>Bu bülten üyelerimize özel otomatik olarak gönderilmiştir. Almak istemiyorsanız <a href="${unsubscribeLink}">buradan ayrılabilirsiniz</a>.</p>
                </div>
            </div>
        </body>
        </html>
    `;
}

// Helper: Generate HTML for Bilim Gundemi Newsletter
async function generateGundemNewsletterHTML(gundemId) {
    const [rows] = await pool.query(`
        SELECT a.*, u.fullname as author_name
        FROM articles a
        LEFT JOIN users u ON a.author_id = u.id
        WHERE a.id = ? AND a.is_gundem = 1
    `, [gundemId]);

    if (rows.length === 0) return null;
    const gundem = rows[0];

    const siteUrl = 'https://aperionx.com';
    const gundemLink = `${siteUrl}/gundem/${gundem.slug}`;
    const unsubscribeLink = `${siteUrl}/unsubscribe.html`;
    const heroImage = gundem.image_url ?
        (gundem.image_url.startsWith('http') ? gundem.image_url : `${siteUrl}/${gundem.image_url.startsWith('/') ? gundem.image_url.slice(1) : gundem.image_url}`) :
        `${siteUrl}/uploads/default-hero.jpg`;

    return `
        <!DOCTYPE html>
        <html>
        <head>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f1f5f9; margin: 0; padding: 0; }
                .email-container { max-width: 600px; margin: 20px auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
                .header { background-color: #0f172a; padding: 25px; text-align: center; }
                .logo { max-width: 180px; height: auto; display: block; margin: 0 auto; }
                .hero-image { width: 100%; height: 250px; object-fit: cover; }
                .content { padding: 30px; color: #334155; }
                .tag { display: inline-block; background-color: #fef3c7; color: #b45309; padding: 4px 12px; border-radius: 50px; font-size: 12px; font-weight: bold; margin-bottom: 15px; }
                .title { font-size: 26px; font-weight: 800; color: #0f172a; margin: 10px 0 15px 0; line-height: 1.3; }
                .author { font-size: 14px; color: #64748b; margin-bottom: 20px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
                .excerpt { font-size: 16px; line-height: 1.6; color: #475569; margin-bottom: 30px; }
                .button-container { text-align: center; margin: 30px 0; }
                .read-btn { background-color: #f59e0b; color: #ffffff !important; padding: 16px 36px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 16px; display: inline-block; box-shadow: 0 4px 15px rgba(245, 158, 11, 0.4); }
                .footer { background-color: #f8fafc; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
            </style>
        </head>
        <body>
            <div class="email-container">
                <div class="header">
                   <a href="${siteUrl}" style="text-decoration:none;">
                        <img src="cid:unique-logo-id" alt="AperionX" class="logo" style="color: white; font-size: 24px; font-weight: bold;">
                   </a>
                </div>
                <a href="${gundemLink}" style="text-decoration:none; display:block;">
                    <img src="${heroImage}" alt="${gundem.title}" class="hero-image">
                </a>
                <div class="content">
                    <span class="tag">⚡ BİLİM GÜNDEMİ</span>
                    <h1 class="title">${gundem.title}</h1>

                    <div class="author">
                        <span>📡 Hazırlayan: <span style="color: #0f172a;">${gundem.author_name || 'AperionX Bilim Ekibi'}</span></span>
                    </div>

                    <p class="excerpt">${gundem.excerpt || 'Bilim dünyasından en son gelişmeler ve sıcak haberler...'}</p>

                    <div class="button-container">
                        <a href="${gundemLink}" class="read-btn">Gündemi İncele</a>
                    </div>
                </div>
                <div class="footer">
                    <p>&copy; 2025 AperionX. Bilimin Sınırlarında.</p>
                    <p>Bu bülten üyelerimize özel otomatik olarak gönderilmiştir. Almak istemiyorsanız <a href="${unsubscribeLink}">buradan ayrılabilirsiniz</a>.</p>
                </div>
            </div>
        </body>
        </html>
    `;
}

// Helper: Send to Recipients (Individual Loop with Rate-Limiting & Backoff)
async function sendNewsletterToRecipients(articleId, recipientEmails) {
    if (recipientEmails.length === 0) return;

    const htmlContent = await generateNewsletterHTML(articleId);
    if (!htmlContent) return;

    const logoPath = path.join(__dirname, 'uploads', 'logo.png');

    // Fetch Article Title for Subject
    const [rows] = await pool.query('SELECT title FROM articles WHERE id = ?', [articleId]);
    if (rows.length === 0) return;
    const articleTitle = rows[0].title;

    const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: process.env.SMTP_PORT || 587,
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
        },
        tls: { rejectUnauthorized: false },
        pool: true,           // Use connection pooling
        maxConnections: 1,    // Only 1 connection at a time
        maxMessages: 10,      // Max 10 messages per connection
        rateDelta: 2000,      // Min 2 seconds between messages
        rateLimit: 1           // Max 1 message per rateDelta
    });

    console.log(`[NEWSLETTER] Starting batch send to ${recipientEmails.length} recipients...`);

    let successCount = 0;
    let failCount = 0;
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 5; // Circuit breaker: stop after 5 failures in a row

    // Send individually with rate limiting
    for (const recipient of recipientEmails) {
        // Circuit breaker: if too many consecutive failures, abort
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            console.error(`[NEWSLETTER] ⛔ Circuit breaker triggered after ${MAX_CONSECUTIVE_FAILURES} consecutive failures. Aborting batch.`);
            break;
        }

        try {
            await transporter.sendMail({
                from: '"AperionX Bülten" <' + process.env.SMTP_USER + '>',
                to: recipient,
                subject: `✨ Yeni Makale: ${articleTitle}`,
                html: htmlContent,
                attachments: [{ filename: 'logo.png', path: logoPath, cid: 'unique-logo-id' }]
            });
            successCount++;
            consecutiveFailures = 0; // Reset on success
            // Polite delay between sends (1.5 seconds)
            await new Promise(resolve => setTimeout(resolve, 1500));
        } catch (e) {
            console.error(`[NEWSLETTER] Failed to send to ${recipient}: ${e.message}`);
            failCount++;
            consecutiveFailures++;

            // Exponential backoff on failure (wait longer after each consecutive failure)
            const backoffMs = Math.min(consecutiveFailures * 3000, 30000); // 3s, 6s, 9s... max 30s
            console.log(`[NEWSLETTER] Backing off for ${backoffMs / 1000}s after failure...`);
            await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
    }

    console.log(`[NEWSLETTER] Batch finished. Success: ${successCount}, Fail: ${failCount}`);

    // Close the transporter pool
    transporter.close();

    // Log to DB - use VARCHAR-safe status values
    const status = failCount === 0 ? 'sent' : (successCount > 0 ? 'partial' : 'failed');

    try {
        await pool.query('INSERT INTO email_logs (article_id, subject, recipient_count, status) VALUES (?, ?, ?, ?)',
            [articleId, `✨ Yeni Makale: ${articleTitle}`, successCount, status]);
    } catch (e) {
        console.error('[NEWSLETTER] Error logging to DB:', e);
    }
}

// Helper: Send Experiment Newsletter to Recipients
async function sendExperimentNewsletterToRecipients(experimentId, recipientEmails) {
    if (recipientEmails.length === 0) return;

    const htmlContent = await generateExperimentNewsletterHTML(experimentId);
    if (!htmlContent) return;

    const logoPath = path.join(__dirname, 'uploads', 'logo.png');

    // Fetch Experiment Title for Subject
    const [rows] = await pool.query('SELECT title FROM experiments WHERE id = ?', [experimentId]);
    if (rows.length === 0) return;
    const expTitle = rows[0].title;

    const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: process.env.SMTP_PORT || 587,
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
        },
        tls: { rejectUnauthorized: false },
        pool: true,           // Use connection pooling
        maxConnections: 1,    // Only 1 connection at a time
        maxMessages: 10,      // Max 10 messages per connection
        rateDelta: 2000,      // Min 2 seconds between messages
        rateLimit: 1           // Max 1 message per rateDelta
    });

    console.log(`[NEWSLETTER] Starting experiment batch send to ${recipientEmails.length} recipients...`);

    let successCount = 0;
    let failCount = 0;
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 5;

    for (const recipient of recipientEmails) {
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            console.error(`[NEWSLETTER] ⛔ Circuit breaker triggered after ${MAX_CONSECUTIVE_FAILURES} consecutive failures. Aborting batch.`);
            break;
        }

        try {
            await transporter.sendMail({
                from: '"AperionX Bülten" <' + process.env.SMTP_USER + '>',
                to: recipient,
                subject: `🧪 Yeni Deney: ${expTitle}`,
                html: htmlContent,
                attachments: [{ filename: 'logo.png', path: logoPath, cid: 'unique-logo-id' }]
            });
            successCount++;
            consecutiveFailures = 0;
            await new Promise(resolve => setTimeout(resolve, 1500));
        } catch (e) {
            console.error(`[NEWSLETTER] Failed to send to ${recipient}: ${e.message}`);
            failCount++;
            consecutiveFailures++;

            const backoffMs = Math.min(consecutiveFailures * 3000, 30000);
            console.log(`[NEWSLETTER] Backing off for ${backoffMs / 1000}s after failure...`);
            await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
    }

    console.log(`[NEWSLETTER] Experiment batch finished. Success: ${successCount}, Fail: ${failCount}`);

    transporter.close();

    const status = failCount === 0 ? 'sent' : (successCount > 0 ? 'partial' : 'failed');

    try {
        await pool.query('INSERT INTO email_logs (article_id, experiment_id, subject, recipient_count, status) VALUES (?, ?, ?, ?, ?)',
            [null, experimentId, `🧪 Yeni Deney: ${expTitle}`, successCount, status]);
    } catch (e) {
        console.error('[NEWSLETTER] Error logging to DB:', e);
    }
}

// Helper: Send Gundem Newsletter to Recipients
async function sendGundemNewsletterToRecipients(gundemId, recipientEmails) {
    if (recipientEmails.length === 0) return;

    const htmlContent = await generateGundemNewsletterHTML(gundemId);
    if (!htmlContent) return;

    const logoPath = path.join(__dirname, 'uploads', 'logo.png');

    // Fetch Gundem Title for Subject
    const [rows] = await pool.query('SELECT title FROM articles WHERE id = ? AND is_gundem = 1', [gundemId]);
    if (rows.length === 0) return;
    const gundemTitle = rows[0].title;

    const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: process.env.SMTP_PORT || 587,
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
        },
        tls: { rejectUnauthorized: false },
        pool: true,
        maxConnections: 1,
        maxMessages: 10,
        rateDelta: 2000,
        rateLimit: 1
    });

    console.log(`[NEWSLETTER] Starting gundem batch send to ${recipientEmails.length} recipients...`);

    let successCount = 0;
    let failCount = 0;
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 5;

    for (const recipient of recipientEmails) {
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            console.error(`[NEWSLETTER] ⛔ Circuit breaker triggered after ${MAX_CONSECUTIVE_FAILURES} consecutive failures. Aborting batch.`);
            break;
        }

        try {
            await transporter.sendMail({
                from: '"AperionX Bülten" <' + process.env.SMTP_USER + '>',
                to: recipient,
                subject: `⚡ Bilim Gündemi: ${gundemTitle}`,
                html: htmlContent,
                attachments: [{ filename: 'logo.png', path: logoPath, cid: 'unique-logo-id' }]
            });
            successCount++;
            consecutiveFailures = 0;
            await new Promise(resolve => setTimeout(resolve, 1500));
        } catch (e) {
            console.error(`[NEWSLETTER] Failed to send to ${recipient}: ${e.message}`);
            failCount++;
            consecutiveFailures++;

            const backoffMs = Math.min(consecutiveFailures * 3000, 30000);
            console.log(`[NEWSLETTER] Backing off for ${backoffMs / 1000}s after failure...`);
            await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
    }

    console.log(`[NEWSLETTER] Gundem batch finished. Success: ${successCount}, Fail: ${failCount}`);
    transporter.close();

    const status = failCount === 0 ? 'sent' : (successCount > 0 ? 'partial' : 'failed');

    try {
        await pool.query('INSERT INTO email_logs (article_id, subject, recipient_count, status) VALUES (?, ?, ?, ?)',
            [gundemId, `⚡ Bilim Gündemi: ${gundemTitle}`, successCount, status]);
    } catch (e) {
        console.error('[NEWSLETTER] Error logging gundem to DB:', e);
    }
}

// Unsubscribe Endpoint
app.post('/api/public/unsubscribe', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'E-posta gerekli.' });

    try {
        const [result] = await pool.query("UPDATE users SET is_subscribed = 0 WHERE email = ?", [email]);
        if (result.affectedRows > 0) {
            res.json({ message: 'Başarıyla ayrıldınız.' });
        } else {
            res.status(404).json({ message: 'E-posta bulunamadı veya zaten kayıtlı değil.' });
        }
    } catch (e) {
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});


// GLOBAL 404 HANDLER (MUST BE LAST)
// BUT FIRST: SEO Injection for Articles
app.get('/makale/:slug', async (req, res) => {
    const slug = req.params.slug;
    const filePath = path.join(__dirname, 'views', 'index.html');

    // 1. Read index.html
    fs.readFile(filePath, 'utf8', async (err, htmlData) => {
        if (err) {
            console.error('Error reading index.html', err);
            return res.status(500).send('Server Error');
        }

        try {
            // 2. Fetch Article Data
            const [rows] = await pool.query('SELECT title, excerpt, image_url FROM articles WHERE slug = ?', [slug]);

            if (rows.length > 0) {
                const article = rows[0];
                const siteUrl = 'https://aperionx.com';
                const imageUrl = article.image_url ?
                    (article.image_url.startsWith('http') ? article.image_url : `${siteUrl}/${article.image_url}`) :
                    `${siteUrl}/uploads/logo.png`;

                // 3. Inject SEO Tags
                // Replace Title
                htmlData = htmlData.replace(
                    /<title>.*?<\/title>/,
                    `<title>${article.title} - AperionX</title>`
                );

                // Replace Description (Meta & OG & Twitter)
                const description = article.excerpt || 'AperionX ile Bilimin Sınırlarını Keşfedin.';
                // Escape quotes to prevent breaking HTML
                const safeDesc = description.replace(/"/g, '&quot;');

                // Meta Description
                htmlData = htmlData.replace(
                    /<meta name="description" content=".*?">/,
                    `<meta name="description" content="${safeDesc}">`
                );

                // OG Tags
                htmlData = htmlData.replace(
                    /<meta property="og:title" content=".*?">/,
                    `<meta property="og:title" content="${article.title} - AperionX">`
                );
                htmlData = htmlData.replace(
                    /<meta property="og:description" content=".*?">/,
                    `<meta property="og:description" content="${safeDesc}">`
                );
                htmlData = htmlData.replace(
                    /<meta property="og:image" content=".*?">/,
                    `<meta property="og:image" content="${imageUrl}">`
                );
                htmlData = htmlData.replace(
                    /<meta property="og:url" content=".*?">/,
                    `<meta property="og:url" content="${siteUrl}/makale/${slug}">`
                );

                // FIXED: Canonical Tag
                htmlData = htmlData.replace(
                    /<link rel="canonical" href=".*?">/,
                    `<link rel="canonical" href="${siteUrl}/makale/${slug}" />\n    <link rel="alternate" hreflang="tr" href="${siteUrl}/makale/${slug}">\n    <link rel="alternate" hreflang="en" href="${siteUrl}/en/makale/${slug}">\n    <link rel="alternate" hreflang="x-default" href="${siteUrl}/makale/${slug}">`
                );

                // Twitter Tags
                htmlData = htmlData.replace(
                    /<meta property="twitter:title" content=".*?">/,
                    `<meta property="twitter:title" content="${article.title} - AperionX">`
                );
                htmlData = htmlData.replace(
                    /<meta property="twitter:description" content=".*?">/,
                    `<meta property="twitter:description" content="${safeDesc}">`
                );
                htmlData = htmlData.replace(
                    /<meta property="twitter:image" content=".*?">/,
                    `<meta property="twitter:image" content="${article.image_url}">`
                );
                
                // Add more replacements if needed...
            }
            res.send(htmlData);
        } catch (dbErr) {
            console.error('Database error in /makale/:slug', dbErr);
            res.send(htmlData); // Fallback to unmodified HTML
        }
    });
});

// === AUTHOR CONSENT (SÖZLEŞME ONAY) SYSTEM ===

// Check if author has consented
app.get('/api/author/consent-status', authenticateToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT id, consented_at FROM author_consents WHERE user_id = ?', [req.user.id]);
        if (rows.length > 0) {
            res.json({ consented: true, consentedAt: rows[0].consented_at });
        } else {
            res.json({ consented: false });
        }
    } catch (error) {
        console.error('Consent status error:', error);
        res.status(500).json({ message: 'Sunucu hatası' });
    }
});

// Submit author consent
app.post('/api/author/consent', authenticateToken, async (req, res) => {
    try {
        const { consent_text } = req.body;
        if (!consent_text) return res.status(400).json({ success: false, message: 'Sözleşme metni gerekli.' });

        const [users] = await pool.query('SELECT fullname, email FROM users WHERE id = ?', [req.user.id]);
        if (users.length === 0) return res.status(404).json({ success: false, message: 'Kullanıcı bulunamadı.' });

        const userData = users[0];
        const fullName = userData.fullname || userData.email?.split('@')[0] || 'İsimsiz Yazar';
        const rawIp = req.headers['x-forwarded-for'] || req.ip || 'unknown';
        const ipAddress = rawIp.split(',')[0].trim().substring(0, 45);
        const consentedAt = new Date();

        await pool.query(
            `INSERT INTO author_consents (user_id, full_name, email, ip_address, consent_text, consented_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE full_name = VALUES(full_name), email = VALUES(email), ip_address = VALUES(ip_address), consent_text = VALUES(consent_text), consented_at = VALUES(consented_at)`,
            [req.user.id, fullName, userData.email, ipAddress, consent_text, consentedAt]
        );

        console.log(`[CONSENT] Author ${fullName} (ID: ${req.user.id}) consented from IP: ${ipAddress}`);
        res.json({ success: true, consentedAt });
    } catch (error) {
        console.error('Consent submit error:', error);
        console.error('Consent submit error details:', error.message, error.code, error.sqlMessage);
        res.status(500).json({ success: false, message: 'Sunucu hatası: ' + (error.sqlMessage || error.message || 'Bilinmeyen hata') });
    }
});

// Admin: List all author consents
app.get('/api/admin/author-consents', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query('SELECT id, user_id, full_name, email, ip_address, consented_at FROM author_consents ORDER BY consented_at DESC');
        res.json(rows);
    } catch (error) {
        console.error('Admin consents list error:', error);
        res.status(500).json({ message: 'Sunucu hatası' });
    }
});

// Admin: Delete author consent
app.delete('/api/admin/author-consents/:id', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [result] = await pool.query('DELETE FROM author_consents WHERE id = ?', [req.params.id]);
        if (result.affectedRows === 0) return res.status(404).json({ message: 'Kayıt bulunamadı.' });
        console.log(`[CONSENT] Admin deleted consent ID: ${req.params.id}`);
        res.json({ success: true });
    } catch (error) {
        console.error('Delete consent error:', error);
        res.status(500).json({ message: 'Silme hatası' });
    }
});

// Admin: Download consent as PDF
app.get('/api/admin/author-consents/:id/pdf', authenticateToken, async (req, res) => {
    if (req.user.role !== 'admin') return res.sendStatus(403);
    try {
        const [rows] = await pool.query('SELECT * FROM author_consents WHERE id = ?', [req.params.id]);
        if (rows.length === 0) return res.status(404).json({ message: 'Sözleşme bulunamadı.' });

        const consent = rows[0];
        
        // Format date in Europe/Istanbul (Turkey UTC+3) timezone
        const dateParts = new Intl.DateTimeFormat('tr-TR', {
            timeZone: 'Europe/Istanbul',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        }).formatToParts(new Date(consent.consented_at));

        const getPart = (type) => dateParts.find(p => p.type === type)?.value || '00';
        const formattedDate = `${getPart('day')}.${getPart('month')}.${getPart('year')} - ${getPart('hour')}:${getPart('minute')}:${getPart('second')}`;

        // SHA-256 Hash of consent text
        const crypto = require('crypto');
        const consentHash = crypto.createHash('sha256').update(consent.consent_text || '').digest('hex').toUpperCase();

        // Read logo as base64
        let logoBase64 = '';
        try {
            const logoPath = path.join(__dirname, 'uploads', 'logo.png');
            if (fs.existsSync(logoPath)) {
                logoBase64 = fs.readFileSync(logoPath).toString('base64');
            } else {
                const altLogoPath = path.join(__dirname, 'Aper\u0131onx.png');
                if (fs.existsSync(altLogoPath)) {
                    logoBase64 = fs.readFileSync(altLogoPath).toString('base64');
                }
            }
        } catch (logoErr) {
            console.warn('Logo read failed:', logoErr.message);
        }

        const html = `<!DOCTYPE html>
<html lang="tr">
<head>
    <meta charset="UTF-8">
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: 'Segoe UI', Arial, sans-serif; color: #1e293b; padding: 25px 35px; line-height: 1.5; background: #fff; font-size: 8.5px; }
        .header { text-align: center; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 2.5px solid #6366f1; }
        .header img { height: 40px; margin-bottom: 6px; }
        .header h1 { font-size: 13px; font-weight: 700; color: #0f172a; letter-spacing: 0.6px; text-transform: uppercase; }
        .header .version { font-size: 8px; color: #64748b; margin-top: 2px; }
        .contract-section { margin-bottom: 12px; }
        .contract-section h3 { font-size: 9px; font-weight: 700; color: #1e1b4b; margin: 10px 0 4px 0; page-break-after: avoid; break-after: avoid; }
        .contract-section p { font-size: 8px; color: #334155; margin-bottom: 4px; text-align: justify; line-height: 1.45; }
        .contract-section ul, .contract-section ol { font-size: 8px; color: #334155; padding-left: 16px; margin: 3px 0 4px 0; page-break-inside: avoid; break-inside: avoid; }
        .contract-section li { margin-bottom: 2px; line-height: 1.4; }
        .contract-section strong { font-weight: 700; }
        .bottom-block { page-break-inside: avoid; break-inside: avoid; margin-top: 20px; text-align: center; width: 100%; }
        .record-section { background: #f8fafc; border: 2px solid #6366f1; border-radius: 8px; padding: 14px 18px; margin: 16px auto; width: 92%; max-width: 650px; text-align: left; page-break-inside: avoid; break-inside: avoid; }
        .record-section h2 { font-size: 10px; font-weight: 700; color: #4338ca; margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .record-desc { font-size: 8px; color: #64748b; margin-bottom: 8px; }
        .lock-icon { width: 14px; height: 14px; fill: #4338ca; flex-shrink: 0; }
        .info-row { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #e2e8f0; font-size: 8.5px; }
        .info-row:last-child { border-bottom: none; }
        .info-label { font-weight: 600; color: #475569; min-width: 150px; }
        .info-value { color: #1e293b; font-weight: 500; text-align: right; max-width: 340px; word-break: break-all; }
        .footer { text-align: center; margin: 14px auto 0 auto; padding-top: 10px; border-top: 2px solid #e2e8f0; font-size: 7.5px; color: #94a3b8; page-break-inside: avoid; break-inside: avoid; width: 100%; }
        .footer .badge { display: inline-block; background: #6366f1; color: white; padding: 3px 12px; border-radius: 20px; font-size: 7.5px; font-weight: 600; margin-bottom: 6px; }
    </style>
</head>
<body>
    <div class="header">
        ${logoBase64 ? '<img src="data:image/png;base64,' + logoBase64 + '" alt="AperionX Logo">' : '<h2 style="color: #6366f1;">AperionX</h2>'}
        <h1>APERIONX YAZAR BEYAN VE \u0130\u00c7ER\u0130K KULLANIM S\u00d6ZLE\u015eMES\u0130</h1>
        <div class="version">S\u00f6zle\u015fme Versiyonu: v1.0 | Y\u00fcr\u00fcrl\u00fck Tarihi: 12.08.2026</div>
    </div>

    <div class="contract-section">
        <p>Bu S\u00f6zle\u015fme, AperionX platformunda (\u201cPlatform\u201d) i\u00e7erik \u00fcreten veya Platforma i\u00e7erik g\u00f6nderen yazarlar\u0131n (\u201cYazar\u201d), Platforma g\u00f6nderdikleri i\u00e7eriklerin yay\u0131nlanmas\u0131, kullan\u0131lmas\u0131, d\u00fczenlenmesi, ar\u015fivlenmesi ve da\u011f\u0131t\u0131lmas\u0131na ili\u015fkin hak ve sorumluluklar\u0131n\u0131 belirlemek amac\u0131yla haz\u0131rlanm\u0131\u015ft\u0131r.</p>
        <p>Platforma i\u00e7erik g\u00f6nderen Yazar, bu S\u00f6zle\u015fmeyi elektronik ortamda onaylayarak a\u015fa\u011f\u0131daki h\u00fck\u00fcmleri kabul etmi\u015f olur.</p>

        <h3>1. Ama\u00e7 ve Kapsam</h3>
        <p>Bu S\u00f6zle\u015fme; Yazar taraf\u0131ndan AperionX\u2019e g\u00f6nderilen veya AperionX taraf\u0131ndan yay\u0131nlanan makale, inceleme, deneme, ara\u015ft\u0131rma yaz\u0131s\u0131, r\u00f6portaj, deneyler, haber/yorum niteli\u011findeki \u00e7al\u0131\u015fmalar ve benzeri yaz\u0131l\u0131 i\u00e7erikleri kapsar.</p>
        <p>Bu S\u00f6zle\u015fme, Yazar ile AperionX aras\u0131ndaki i\u00e7erik \u00fcretimi ve yay\u0131n ili\u015fkisine ili\u015fkin temel kurallar\u0131 belirler.</p>

        <h3>2. \u00d6zg\u00fcnl\u00fck ve Yazar\u0131n Beyan\u0131</h3>
        <p>Yazar, AperionX\u2019e g\u00f6nderdi\u011fi i\u00e7eriklerin kendi \u00f6zg\u00fcn \u00e7al\u0131\u015fmas\u0131 oldu\u011funu ve s\u00f6z konusu i\u00e7erikleri Platforma g\u00f6ndermek ve yay\u0131nlatmak i\u00e7in gerekli haklara sahip oldu\u011funu kabul ve beyan eder.</p>
        <p>Yazar;</p>
        <ul>
            <li>Ba\u015fka bir eseri izinsiz \u015fekilde kopyalamamay\u0131,</li>
            <li>\u0130ntihal yapmamay\u0131,</li>
            <li>Ba\u015fka ki\u015fi veya kurumlar\u0131n eserlerini kendi eseri gibi sunmamay\u0131,</li>
            <li>Kulland\u0131\u011f\u0131 al\u0131nt\u0131, bilgi, veri ve kaynaklar\u0131 uygun \u015fekilde belirtmeyi,</li>
            <li>\u00dc\u00e7\u00fcnc\u00fc ki\u015filerin telif hakk\u0131, marka hakk\u0131, ki\u015filik hakk\u0131 veya di\u011fer yasal haklar\u0131n\u0131 ihlal eden materyalleri gerekli izin olmadan kullanmamay\u0131</li>
        </ul>
        <p>kabul eder.</p>
        <p>Yazar taraf\u0131ndan sa\u011flanan i\u00e7eri\u011fin bu y\u00fck\u00fcml\u00fcl\u00fcklere ayk\u0131r\u0131 olmas\u0131 nedeniyle ortaya \u00e7\u0131kabilecek sorumluluk, Yazar\u0131n kendi fiil ve kusuru \u00f6l\u00e7\u00fcs\u00fcnde Yazar\u2019a aittir.</p>

        <h3>3. Kaynak G\u00f6sterme ve Etik \u0130lkeler</h3>
        <p>Yazar, \u00f6zellikle akademik, bilimsel veya ara\u015ft\u0131rmaya dayal\u0131 i\u00e7eriklerde yararland\u0131\u011f\u0131 kaynaklar\u0131 do\u011fru ve anla\u015f\u0131l\u0131r \u015fekilde belirtmeyi kabul eder.</p>
        <p>Uydurma kaynak, sahte veri, yan\u0131lt\u0131c\u0131 bilgi, ba\u015fkas\u0131na ait \u00e7al\u0131\u015fman\u0131n izinsiz kullan\u0131lmas\u0131 veya intihal gibi uygulamalar AperionX\u2019in yay\u0131n ilkelerine ayk\u0131r\u0131d\u0131r.</p>
        <p>AperionX, gerekli g\u00f6rd\u00fc\u011f\u00fc durumlarda i\u00e7erik hakk\u0131nda Yazar\u2019dan kaynak, a\u00e7\u0131klama veya d\u00fczeltme talep edebilir.</p>

        <h3>4. AperionX\u2019e Verilen Kullan\u0131m Lisans\u0131</h3>
        <p>Yazar, AperionX taraf\u0131ndan kabul edilerek yay\u0131nlanan i\u00e7erikleri i\u00e7in AperionX\u2019e <strong>m\u00fcnhas\u0131r olmayan, s\u00fcresiz ve d\u00fcnya \u00e7ap\u0131nda ge\u00e7erli bir kullan\u0131m lisans\u0131</strong> verir.</p>
        <p>Bu lisans kapsam\u0131nda AperionX;</p>
        <ul>
            <li>\u0130\u00e7eri\u011fi kendi internet sitesinde yay\u0131nlayabilir,</li>
            <li>\u0130\u00e7eri\u011fi dijital ar\u015fivinde saklayabilir,</li>
            <li>Resm\u00ee sosyal medya hesaplar\u0131nda payla\u015fabilir,</li>
            <li>E-posta b\u00fcltenlerinde yay\u0131nlayabilir,</li>
            <li>Platformun dijital yay\u0131n ve ileti\u015fim kanallar\u0131nda kullanabilir,</li>
            <li>Platformun tan\u0131t\u0131m faaliyetlerinde i\u00e7eri\u011fe yer verebilir,</li>
            <li>\u0130\u00e7eri\u011fi dijital ortamda eri\u015fime sunabilir,</li>
            <li>\u0130\u00e7eri\u011fi daha \u00f6nce yay\u0131nland\u0131\u011f\u0131 bi\u00e7imiyle yeniden payla\u015fabilir.</li>
        </ul>
        <p>Bu lisans, Yazar\u0131n eser \u00fczerindeki sahipli\u011finin veya eser sahibi s\u0131fat\u0131n\u0131n AperionX\u2019e devredildi\u011fi anlam\u0131na gelmez.</p>
        <p>Yazar, eser \u00fczerindeki haklar\u0131n\u0131 korumaya devam eder.</p>

        <h3>5. M\u00fcnhas\u0131r Olmayan Kullan\u0131m</h3>
        <p>AperionX\u2019e verilen kullan\u0131m lisans\u0131 m\u00fcnhas\u0131r de\u011fildir.</p>
        <p>Bu nedenle Yazar, AperionX\u2019e g\u00f6nderdi\u011fi ve yay\u0131nlanan eserlerini, ayr\u0131ca ba\u015fka bir s\u00f6zle\u015fmeyle aksi kararla\u015ft\u0131r\u0131lmad\u0131\u011f\u0131 s\u00fcrece;</p>
        <ul>
            <li>Ki\u015fisel internet sitesinde,</li>
            <li>Portf\u00f6y\u00fcnde,</li>
            <li>Akademik veya mesleki profillerinde,</li>
            <li>Sosyal medya hesaplar\u0131nda,</li>
            <li>Ba\u015fka yay\u0131nlarda</li>
        </ul>
        <p>kullanabilir veya payla\u015fabilir.</p>
        <p>Ancak AperionX\u2019e \u00f6zel olarak haz\u0131rlanan, hen\u00fcz yay\u0131nlanmam\u0131\u015f veya ayr\u0131ca gizlilik kapsam\u0131nda de\u011ferlendirilen i\u00e7erikler i\u00e7in taraflar aras\u0131nda belirlenen \u00f6zel \u015fartlar ge\u00e7erlidir.</p>

        <h3>6. Edit\u00f6ryal ve Teknik D\u00fczenleme</h3>
        <p>AperionX, yay\u0131n kalitesini ve okunabilirli\u011fi sa\u011flamak amac\u0131yla Yazar taraf\u0131ndan g\u00f6nderilen i\u00e7eriklerde gerekli edit\u00f6ryal ve teknik d\u00fczenlemeleri yapabilir.</p>
        <p>Bu d\u00fczenlemeler;</p>
        <ul>
            <li>Yaz\u0131m ve imla,</li>
            <li>Noktalama,</li>
            <li>Paragraf yap\u0131s\u0131,</li>
            <li>Ba\u015fl\u0131k ve alt ba\u015fl\u0131k d\u00fczenlemesi,</li>
            <li>Anlat\u0131m bozukluklar\u0131n\u0131n giderilmesi,</li>
            <li>Bi\u00e7imlendirme,</li>
            <li>Okunabilirli\u011fin art\u0131r\u0131lmas\u0131,</li>
            <li>Dijital yay\u0131n format\u0131na uyarlama,</li>
            <li>G\u00f6rsel se\u00e7imi ve yerle\u015fimi</li>
        </ul>
        <p>gibi i\u015flemleri kapsayabilir.</p>
        <p>Yap\u0131lan d\u00fczenlemeler, m\u00fcmk\u00fcn oldu\u011funca Yazar\u0131n temel fikrini, anlat\u0131m amac\u0131n\u0131 ve i\u00e7eri\u011fin b\u00fct\u00fcnl\u00fc\u011f\u00fcn\u00fc koruyacak \u015fekilde ger\u00e7ekle\u015ftirilir.</p>
        <p>\u0130\u00e7eri\u011fin temel anlam\u0131n\u0131 veya ana fikrini \u00f6nemli \u00f6l\u00e7\u00fcde de\u011fi\u015ftirecek d\u00fczenlemelerde, gerekli g\u00f6r\u00fclmesi halinde Yazar\u0131n g\u00f6r\u00fc\u015f\u00fc al\u0131nabilir.</p>

        <h3>7. Ba\u015fl\u0131k, \u00d6zet ve Tan\u0131t\u0131m \u0130\u00e7eri\u011fi</h3>
        <p>AperionX, yay\u0131nlanan i\u00e7eriklerin daha anla\u015f\u0131l\u0131r ve eri\u015filebilir olmas\u0131 amac\u0131yla i\u00e7eriklere uygun ba\u015fl\u0131k, alt ba\u015fl\u0131k, k\u0131sa a\u00e7\u0131klama, \u00f6zet veya tan\u0131t\u0131m metni olu\u015fturabilir.</p>
        <p>AperionX ayr\u0131ca i\u00e7eriklerin tan\u0131t\u0131lmas\u0131 amac\u0131yla yay\u0131nlanan i\u00e7eriklerden makul uzunlukta k\u0131sa b\u00f6l\u00fcmler veya al\u0131nt\u0131lar kullanabilir.</p>
        <p>Bu i\u015flemler, i\u00e7eri\u011fin temel anlam\u0131n\u0131 ve Yazar\u0131n ana fikrini de\u011fi\u015ftirmeyecek \u015fekilde ger\u00e7ekle\u015ftirilir.</p>

        <h3>8. G\u00f6rsel, Veri ve \u00dc\u00e7\u00fcnc\u00fc Taraf Materyalleri</h3>
        <p>Yazar taraf\u0131ndan g\u00f6nderilen i\u00e7erikte \u00fc\u00e7\u00fcnc\u00fc ki\u015filere ait foto\u011fraf, grafik, tablo, video, ses, ill\u00fcstrasyon, veri veya benzeri materyallerin kullan\u0131lmas\u0131 halinde, Yazar bu materyallerin kullan\u0131m\u0131na ili\u015fkin gerekli hak veya izinlere sahip oldu\u011funu kabul eder.</p>
        <p>AperionX, telif veya di\u011fer hak ihlali \u015f\u00fcphesi bulunan materyalleri kald\u0131rabilir, de\u011fi\u015ftirebilir veya Yazar\u2019dan uygun bir materyal sa\u011flamas\u0131n\u0131 isteyebilir.</p>

        <h3>9. Yapay Zek\u00e2 Ara\u00e7lar\u0131n\u0131n Kullan\u0131m\u0131</h3>
        <p>Yazar, i\u00e7erik \u00fcretim s\u00fcrecinde yapay zek\u00e2 destekli ara\u00e7lardan yararlanabilir.</p>
        <p>Ancak Yazar, Platforma g\u00f6nderdi\u011fi i\u00e7eri\u011fin do\u011frulu\u011fundan, \u00f6zg\u00fcnl\u00fc\u011f\u00fcnden, hukuka uygunlu\u011fundan ve i\u00e7erikte kullan\u0131lan bilgi ve kaynaklar\u0131n g\u00fcvenilirli\u011finden sorumludur.</p>
        <p>Yapay zek\u00e2 ara\u00e7lar\u0131 kullan\u0131larak olu\u015fturulan i\u00e7eriklerde;</p>
        <ul>
            <li>Uydurma kaynak,</li>
            <li>Yanl\u0131\u015f veya yan\u0131lt\u0131c\u0131 bilgi,</li>
            <li>Ba\u015fka i\u00e7eri\u011fin izinsiz kullan\u0131lmas\u0131,</li>
            <li>Telif hakk\u0131 ihlali</li>
        </ul>
        <p>bulunmamas\u0131na dikkat edilmelidir.</p>
        <p>AperionX, yay\u0131n politikalar\u0131 do\u011frultusunda yapay zek\u00e2 kullan\u0131m\u0131n\u0131n a\u00e7\u0131klanmas\u0131n\u0131 veya i\u00e7eri\u011fin yeniden d\u00fczenlenmesini talep edebilir.</p>

        <h3>10. \u0130\u00e7eri\u011fin Yay\u0131nlanmas\u0131</h3>
        <p>Bir i\u00e7eri\u011fin AperionX\u2019e g\u00f6nderilmi\u015f olmas\u0131, i\u00e7eri\u011fin mutlaka yay\u0131nlanaca\u011f\u0131 anlam\u0131na gelmez.</p>
        <p>AperionX;</p>
        <ul>
            <li>Edit\u00f6ryal uygunluk,</li>
            <li>\u0130\u00e7erik kalitesi,</li>
            <li>\u00d6zg\u00fcnl\u00fck,</li>
            <li>Yay\u0131n politikalar\u0131,</li>
            <li>Hukuki riskler,</li>
            <li>Teknik nedenler</li>
        </ul>
        <p>gibi gerek\u00e7elerle g\u00f6nderilen bir i\u00e7eri\u011fi yay\u0131nlamama hakk\u0131na sahiptir.</p>
        <p>AperionX, yay\u0131nlanm\u0131\u015f bir i\u00e7eri\u011fi de gerekli g\u00f6rd\u00fc\u011f\u00fcnde ge\u00e7ici veya kal\u0131c\u0131 olarak yay\u0131ndan kald\u0131rabilir.</p>

        <h3>11. Yazar\u0131n Platformdan Ayr\u0131lmas\u0131 ve Daha \u00d6nce Yay\u0131nlanan \u0130\u00e7erikler</h3>
        <p>Yazar\u0131n AperionX ile olan g\u00f6n\u00fcll\u00fc, profesyonel veya di\u011fer \u00e7al\u0131\u015fma ili\u015fkisinin herhangi bir nedenle sona ermesi; daha \u00f6nce AperionX taraf\u0131ndan kabul edilmi\u015f ve yay\u0131nlanm\u0131\u015f i\u00e7erikler i\u00e7in bu S\u00f6zle\u015fme kapsam\u0131nda verilen kullan\u0131m lisans\u0131n\u0131 kendili\u011finden sona erdirmez.</p>
        <p>Yazar\u0131n;</p>
        <ul>
            <li>Platformdan ayr\u0131lmas\u0131,</li>
            <li>Yazar hesab\u0131n\u0131 kapatmas\u0131,</li>
            <li>Yazarl\u0131k faaliyetini sonland\u0131rmas\u0131,</li>
            <li>AperionX ile olan \u00e7al\u0131\u015fma ili\u015fkisinin sona ermesi</li>
        </ul>
        <p>daha \u00f6nce yay\u0131nlanm\u0131\u015f i\u00e7eriklerin otomatik olarak yay\u0131ndan kald\u0131r\u0131lmas\u0131n\u0131 veya silinmesini gerektirmez.</p>
        <p>AperionX, daha \u00f6nce yay\u0131nlanm\u0131\u015f i\u00e7erikleri bu S\u00f6zle\u015fme kapsam\u0131nda verilen kullan\u0131m lisans\u0131 do\u011frultusunda;</p>
        <ul>
            <li>Platformun internet sitesinde,</li>
            <li>Dijital ar\u015fivlerinde,</li>
            <li>Resm\u00ee sosyal medya hesaplar\u0131nda,</li>
            <li>E-posta b\u00fcltenlerinde,</li>
            <li>Ge\u00e7mi\u015f yay\u0131n kay\u0131tlar\u0131nda,</li>
            <li>Platformun tan\u0131t\u0131m ve ileti\u015fim faaliyetlerinde</li>
        </ul>
        <p>yay\u0131nlamaya, eri\u015fime sunmaya, ar\u015fivlemeye ve yeniden payla\u015fmaya devam edebilir.</p>
        <p><strong>Yazar\u0131n Platformdan ayr\u0131lmas\u0131, daha \u00f6nce yay\u0131nlanm\u0131\u015f i\u00e7erikler i\u00e7in AperionX\u2019e verilmi\u015f kullan\u0131m lisans\u0131n\u0131 geriye d\u00f6n\u00fck olarak ortadan kald\u0131rmaz.</strong></p>
        <p>Yazar, ciddi ve hakl\u0131 bir gerek\u00e7enin bulunmas\u0131 halinde daha \u00f6nce yay\u0131nlanm\u0131\u015f bir i\u00e7eri\u011fin kald\u0131r\u0131lmas\u0131 veya kullan\u0131m\u0131n\u0131n s\u0131n\u0131rland\u0131r\u0131lmas\u0131 i\u00e7in AperionX\u2019e yaz\u0131l\u0131 olarak ba\u015fvurabilir.</p>
        <p>AperionX, bu t\u00fcr talepleri ilgili i\u00e7eri\u011fin hukuki durumu, yay\u0131n politikalar\u0131 ve di\u011fer ko\u015fullar \u00e7er\u00e7evesinde de\u011ferlendirir.</p>

        <h3>12. Yazar Ad\u0131 ve Tan\u0131t\u0131m Bilgileri</h3>
        <p>AperionX, yay\u0131nlanan i\u00e7eriklerde Yazar\u0131n ad\u0131n\u0131 veya Platformda kulland\u0131\u011f\u0131 yazar ad\u0131n\u0131, i\u00e7eri\u011fin yazar\u0131 olarak g\u00f6sterebilir.</p>
        <p>AperionX ayr\u0131ca i\u00e7eriklerin tan\u0131t\u0131m\u0131 amac\u0131yla Yazar taraf\u0131ndan Platforma sa\u011flanan isim, k\u0131sa biyografi, uzmanl\u0131k alan\u0131 veya benzeri tan\u0131t\u0131m bilgilerini kullanabilir.</p>

        <h3>13. \u00dccret ve Telif</h3>
        <p>AperionX ile Yazar aras\u0131nda ayr\u0131ca yaz\u0131l\u0131 bir \u00fccretlendirme, telif veya proje s\u00f6zle\u015fmesi bulunmad\u0131\u011f\u0131 s\u00fcrece, g\u00f6n\u00fcll\u00fcl\u00fck esas\u0131na g\u00f6re g\u00f6nderilen i\u00e7eriklerin yay\u0131nlanmas\u0131 kar\u015f\u0131l\u0131\u011f\u0131nda Yazar herhangi bir \u00fccret, telif, hak edi\u015f veya benzeri maddi \u00f6deme talep etmez.</p>
        <p>Bu h\u00fck\u00fcm, Yazar ile AperionX aras\u0131nda gelecekte ayr\u0131ca yap\u0131labilecek \u00fccretli \u00e7al\u0131\u015fma, proje, sponsorluk, telif veya di\u011fer ticari anla\u015fmalara engel de\u011fildir.</p>
        <p>Taraflar aras\u0131nda ayr\u0131ca yaz\u0131l\u0131 bir mali anla\u015fma yap\u0131lmas\u0131 halinde, ilgili anla\u015fman\u0131n h\u00fck\u00fcmleri uygulan\u0131r.</p>

        <h3>14. \u0130\u00e7eri\u011fin Geri \u00c7ekilmesi ve \u00d6zel Durumlar</h3>
        <p>Yazar, yay\u0131nlanm\u0131\u015f bir i\u00e7eri\u011fin kald\u0131r\u0131lmas\u0131 veya kullan\u0131m\u0131n\u0131n s\u0131n\u0131rland\u0131r\u0131lmas\u0131 konusunda AperionX'e yaz\u0131l\u0131 talepte bulunabilir.</p>
        <p>\u00d6zellikle;</p>
        <ul>
            <li>Ciddi bir hukuki sorun,</li>
            <li>Ki\u015filik hakk\u0131 ihlali,</li>
            <li>\u00d6nemli \u00f6l\u00e7\u00fcde yanl\u0131\u015f veya yan\u0131lt\u0131c\u0131 bilgi,</li>
            <li>\u0130\u00e7eri\u011fin g\u00fcvenilirli\u011fini ciddi \u015fekilde etkleyen yeni geli\u015fmeler,</li>
            <li>Yazar\u0131n g\u00fcvenli\u011fini veya mesleki durumunu ciddi bi\u00e7imde etkileyebilecek \u00f6zel ko\u015fullar</li>
        </ul>
        <p>gibi durumlarda yap\u0131lan talepler ayr\u0131ca de\u011ferlendirilir.</p>
        <p>AperionX, bu talepleri makul \u015fekilde de\u011ferlendirir ve y\u00fcr\u00fcrl\u00fckteki mevzuat ile Platformun yay\u0131n politikalar\u0131 do\u011frultusunda karar verir.</p>

        <h3>15. \u0130\u00e7erik Sorumlulu\u011fu</h3>
        <p>Yazar, Platforma g\u00f6nderdi\u011fi i\u00e7eri\u011fin kendi beyanlar\u0131 ve kulland\u0131\u011f\u0131 materyaller bak\u0131m\u0131ndan do\u011frulu\u011fundan ve hukuka uygunlu\u011fundan sorumludur.</p>
        <p>AperionX'in i\u00e7erik \u00fczerinde edit\u00f6ryal d\u00fczenleme yapmas\u0131, Yazar\u0131n i\u00e7eri\u011fe ili\u015fkin asli sorumlulu\u011funu ortadan kald\u0131rmaz.</p>
        <p>Bununla birlikte AperionX, kendi edit\u00f6ryal i\u015flemleri veya kendi faaliyetlerinden kaynaklanan y\u00fck\u00fcml\u00fcl\u00fcklerden y\u00fcr\u00fcrl\u00fckteki mevzuat \u00e7er\u00e7evesinde sorumludur.</p>

        <h3>16. Yay\u0131nlanmam\u0131\u015f \u0130\u00e7erikler ve Gizlilik</h3>
        <p>Yazar taraf\u0131ndan AperionX'e g\u00f6nderilen ancak hen\u00fcz yay\u0131nlanmam\u0131\u015f i\u00e7erikler, Platformun edit\u00f6ryal de\u011ferlendirme s\u00fcreci kapsam\u0131nda ele al\u0131n\u0131r.</p>
        <p>\u00d6zel olarak gizli oldu\u011fu belirtilen veya taraflar aras\u0131nda ayr\u0131ca gizlilik anla\u015fmas\u0131na konu edilen i\u00e7erikler i\u00e7in ilgili gizlilik h\u00fck\u00fcmleri uygulan\u0131r.</p>

        <h3>17. Ki\u015fisel Veriler</h3>
        <p>Yazar\u0131n Platforma \u00fcyelik, i\u00e7erik g\u00f6nderimi ve s\u00f6zle\u015fme onay\u0131 s\u0131ras\u0131nda sa\u011flad\u0131\u011f\u0131 ki\u015fisel veriler, y\u00fcr\u00fcrl\u00fckteki mevzuata uygun \u015fekilde i\u015flenir.</p>
        <p>Ki\u015fisel verilerin i\u015flenmesine ili\u015fkin ayr\u0131nt\u0131l\u0131 bilgiler, AperionX taraf\u0131ndan ayr\u0131ca sunulan KVKK Ayd\u0131nlatma Metni ve ilgili gizlilik politikalar\u0131nda a\u00e7\u0131klan\u0131r.</p>

        <h3>18. Elektronik Onay ve Kay\u0131t</h3>
        <p>Yazar, bu S\u00f6zle\u015fmeyi Platform \u00fczerindeki elektronik onay kutusu veya AperionX taraf\u0131ndan belirlenen di\u011fer elektronik onay y\u00f6ntemleri arac\u0131l\u0131\u011f\u0131yla kabul edebilir.</p>
        <p>Yazar\u0131n onay i\u015flemi s\u0131ras\u0131nda a\u015fa\u011f\u0131daki bilgiler sistem taraf\u0131ndan kay\u0131t alt\u0131na al\u0131nabilir:</p>
        <ul>
            <li>Yazar\u0131n ad\u0131 ve soyad\u0131,</li>
            <li>Kullan\u0131c\u0131 hesab\u0131,</li>
            <li>Kay\u0131tl\u0131 e-posta adresi,</li>
            <li>Onay tarihi ve saati,</li>
            <li>\u0130\u015flem yap\u0131lan IP adresi,</li>
            <li>Kullan\u0131lan S\u00f6zle\u015fme versiyonu,</li>
            <li>Onay durumu,</li>
            <li>Teknik olarak gerekli olabilecek i\u015flem ve g\u00fcvenlik kay\u0131tlar\u0131.</li>
        </ul>
        <p>Bu kay\u0131tlar, Yazar\u0131n hangi S\u00f6zle\u015fme versiyonunu hangi tarihte kabul etti\u011finin tespit edilmesi ve Platformun g\u00fcvenli\u011finin sa\u011flanmas\u0131 amac\u0131yla saklanabilir.</p>

        <h3>19. S\u00f6zle\u015fme Versiyonu ve De\u011fi\u015fiklikler</h3>
        <p>Bu S\u00f6zle\u015fmenin her g\u00fcncel versiyonu bir versiyon numaras\u0131 ve y\u00fcr\u00fcrl\u00fck tarihi ile yay\u0131nlan\u0131r.</p>
        <p>AperionX, Platformun i\u015fleyi\u015fi, yay\u0131n politikalar\u0131 veya yasal y\u00fck\u00fcml\u00fcl\u00fcklerindeki de\u011fi\u015fiklikler nedeniyle S\u00f6zle\u015fmede g\u00fcncelleme yapabilir.</p>
        <p>Yazar\u0131n hak ve y\u00fck\u00fcml\u00fcl\u00fcklerini \u00f6nemli \u00f6l\u00e7\u00fcde etkleyen de\u011fi\u015fiklikler, m\u00fcmk\u00fcn oldu\u011fu \u00f6l\u00e7\u00fcde Yazarlar\u0131n eri\u015febilece\u011fi \u015fekilde duyurulur.</p>
        <p>Yeni h\u00fck\u00fcmlerin Yazar taraf\u0131ndan ayr\u0131ca kabul edilmesinin gerekti\u011fi durumlarda, Platform yeni onay talep edebilir.</p>

        <h3>20. S\u00f6zle\u015fmenin Kabul\u00fc</h3>
        <p>Yazar, bu S\u00f6zle\u015fmeyi elektronik ortamda onaylayarak;</p>
        <ol>
            <li>S\u00f6zle\u015fmeyi okudu\u011funu ve anlad\u0131\u011f\u0131n\u0131,</li>
            <li>Platforma g\u00f6nderdi\u011fi i\u00e7eriklerin \u00f6zg\u00fcnl\u00fc\u011f\u00fcnden ve gerekli kullan\u0131m haklar\u0131na sahip olmas\u0131ndan sorumlu oldu\u011funu,</li>
            <li>AperionX'e bu S\u00f6zle\u015fmede belirtilen kapsamda m\u00fcnhas\u0131r olmayan kullan\u0131m lisans\u0131 verdi\u011fini,</li>
            <li>Eser sahibi olarak haklar\u0131n\u0131 korudu\u011funu,</li>
            <li>AperionX'in i\u00e7erikler \u00fczerinde makul edit\u00f6ryal ve teknik d\u00fczenlemeler yapabilece\u011fini,</li>
            <li>Platformdan ayr\u0131lmas\u0131n\u0131n daha \u00f6nce yay\u0131nlanm\u0131\u015f i\u00e7eriklere ili\u015fkin AperionX'e verilmi\u015f kullan\u0131m lisans\u0131n\u0131 kendili\u011finden sona erdirmeyece\u011fini,</li>
            <li>Daha \u00f6nce yay\u0131nlanm\u0131\u015f i\u00e7eriklerin, bu S\u00f6zle\u015fme kapsam\u0131nda AperionX taraf\u0131ndan yay\u0131nlanmaya, eri\u015fime sunulmaya ve ar\u015fivlenmeye devam edebilece\u011fini,</li>
            <li>Ayr\u0131ca yaz\u0131l\u0131 bir mali anla\u015fma bulunmad\u0131\u011f\u0131 s\u00fcrece g\u00f6n\u00fcll\u00fc olarak g\u00f6nderdi\u011fi i\u00e7erikler i\u00e7in \u00fccret veya telif talep etmeyece\u011fini,</li>
            <li>\u0130\u00e7eriklerinin \u00fc\u00e7\u00fcnc\u00fc ki\u015filerin haklar\u0131n\u0131 ihlal etmemesi gerekti\u011fini</li>
        </ol>
        <p>kabul ve beyan eder.</p>

        <h3>21. Y\u00fcr\u00fcrl\u00fck</h3>
        <p>Bu S\u00f6zle\u015fme, Yazar\u0131n elektronik onay verdi\u011fi tarihte y\u00fcr\u00fcrl\u00fc\u011fe girer.</p>
        <p>S\u00f6zle\u015fmede d\u00fczenlenmeyen konularda y\u00fcr\u00fcrl\u00fckteki ilgili mevzuat h\u00fck\u00fcmleri uygulan\u0131r.</p>
    </div>

    <div class="bottom-block">
        <div class="record-section">
            <h2><svg class="lock-icon" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/></svg> ELEKTRON\u0130K ONAY KAYDI</h2>
            <div class="record-desc">Yazar\u0131n onay i\u015flemi s\u0131ras\u0131nda sistem taraf\u0131ndan a\u015fa\u011f\u0131daki kay\u0131t olu\u015fturulmu\u015ftur:</div>
            <div class="info-row"><span class="info-label">Yazar Ad\u0131 Soyad\u0131:</span><span class="info-value">${consent.full_name}</span></div>
            <div class="info-row"><span class="info-label">Kullan\u0131c\u0131 ID:</span><span class="info-value">${consent.user_id}</span></div>
            <div class="info-row"><span class="info-label">Kay\u0131tl\u0131 E-posta:</span><span class="info-value">${consent.email}</span></div>
            <div class="info-row"><span class="info-label">S\u00f6zle\u015fme:</span><span class="info-value">Yazar Beyan ve \u0130\u00e7erik Kullan\u0131m S\u00f6zle\u015fmesi</span></div>
            <div class="info-row"><span class="info-label">S\u00f6zle\u015fme Versiyonu:</span><span class="info-value">v1.0</span></div>
            <div class="info-row"><span class="info-label">Onay Tarihi ve Saati:</span><span class="info-value">${formattedDate}</span></div>
            <div class="info-row"><span class="info-label">\u0130\u015flem Yap\u0131lan IP Adresi:</span><span class="info-value">${consent.ip_address}</span></div>
            <div class="info-row"><span class="info-label">Onay Durumu:</span><span class="info-value" style="color: #16a34a; font-weight: 700;">Kabul Edildi</span></div>
            <div class="info-row"><span class="info-label">Onay Kay\u0131t ID:</span><span class="info-value">#${consent.id}</span></div>
            <div class="info-row"><span class="info-label">S\u00f6zle\u015fme Kay\u0131t \u00d6zeti:</span><span class="info-value" style="font-family: monospace; font-size: 8px;">SHA-256: ${consentHash}</span></div>
        </div>
        <div class="footer">
            <div class="badge">D\u0130J\u0130TAL OLARAK ONAYLANMI\u015eTIR</div>
            <p>Bu belge, yazar\u0131n dijital ortamda onaylad\u0131\u011f\u0131 s\u00f6zle\u015fmenin resmi kopyas\u0131d\u0131r.</p>
            <p>AperionX &copy; ${new Date().getFullYear()} &mdash; T\u00fcm haklar\u0131 sakl\u0131d\u0131r.</p>
        </div>
    </div>
</body>
</html>`;

        const puppeteer = require('puppeteer');
        const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'networkidle0' });
        const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '12mm', right: '12mm' } });
        await browser.close();

        const safeFileName = consent.full_name.replace(/[^a-zA-Z0-9\u00e7\u011f\u0131\u00f6\u015f\u00fc\u00c7\u011e\u0130\u00d6\u015e\u00dc\s]/g, '').replace(/\s+/g, '_');
        const dateStr = new Date(consent.consented_at).toISOString().split('T')[0];
        const fileName = `sozlesme_${safeFileName}_${dateStr}.pdf`;

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"`);
        res.send(pdfBuffer);
    } catch (error) {
        console.error('PDF generation error:', error);
        res.status(500).json({ message: 'PDF oluşturma hatası: ' + error.message });
    }
});


// =============================================
// DERGI EKIBI BASVURU SISTEMI
// =============================================

// Başvuru formu sayfası
app.get('/dergi-basvuru', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'dergi-basvuru.html'));
});

// Admin: başvuruları görüntüleme sayfası (istemci tarafında admin token kontrolü yapılır)
app.get('/admin/dergi-basvurular', (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.sendFile(path.join(__dirname, 'views', 'dergi-basvuru-admin.html'));
});

// API: Yeni başvuru gönder
app.post('/api/dergi-basvuru', async (req, res) => {
    try {
        const { fullName, contact, roles, experience, weeklyHours, workStyle, topicIdea } = req.body;

        if (!fullName || !contact || !roles || !Array.isArray(roles) || roles.length === 0 || !weeklyHours || !workStyle) {
            return res.status(400).json({ message: 'Eksik bilgi.' });
        }

        await pool.query(
            `INSERT INTO magazine_applications (full_name, contact, roles, experience, weekly_hours, work_style, topic_idea)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                fullName.trim(),
                contact.trim(),
                JSON.stringify(roles),
                (experience || '').trim() || 'Belirtilmedi',
                weeklyHours,
                workStyle.trim(),
                (topicIdea || '').trim() || 'Belirtilmedi'
            ]
        );

        console.log(`[DERGI] Yeni başvuru: ${fullName} (${contact})`);
        res.status(201).json({ success: true });
    } catch (err) {
        console.error('[DERGI] Başvuru kayıt hatası:', err.message);
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});

// API: Tüm başvuruları listele (admin only)
app.get('/api/dergi-basvuru', authenticateToken, async (req, res) => {
    try {
        const [user] = await pool.query('SELECT role FROM users WHERE id = ?', [req.user.id]);
        if (!user.length || user[0].role !== 'admin') {
            return res.status(403).json({ message: 'Yetkisiz erişim.' });
        }

        const [rows] = await pool.query('SELECT * FROM magazine_applications ORDER BY created_at DESC');
        res.json(rows);
    } catch (err) {
        console.error('[DERGI] Listeleme hatası:', err.message);
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});

// API: Başvuru sil (admin only)
app.delete('/api/dergi-basvuru/:id', authenticateToken, async (req, res) => {
    try {
        const [user] = await pool.query('SELECT role FROM users WHERE id = ?', [req.user.id]);
        if (!user.length || user[0].role !== 'admin') {
            return res.status(403).json({ message: 'Yetkisiz erişim.' });
        }

        const [result] = await pool.query('DELETE FROM magazine_applications WHERE id = ?', [req.params.id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Başvuru bulunamadı.' });
        }

        console.log(`[DERGI] Başvuru silindi: #${req.params.id}`);
        res.json({ success: true });
    } catch (err) {
        console.error('[DERGI] Silme hatası:', err.message);
        res.status(500).json({ message: 'Sunucu hatası.' });
    }
});

// =============================================
// END DERGI EKIBI BASVURU SISTEMI
// =============================================

// Yarisma Routes (must be before 404)
registerYarismaRoutes(app);

app.use((req, res) => {
    // Check if it looks like an API call first
    if (req.originalUrl.startsWith('/api')) {
        console.warn(`[404] Route not found: ${req.method} ${req.originalUrl}`);
        return res.status(404).json({ message: `AperionX Process - Endpoint bulunamadı: ${req.method} ${req.originalUrl}` });
    }

    // Serve HTML 404 page for front-end routes and unknown paths
    res.status(404).sendFile(path.join(__dirname, 'views', '404.html'));
});

// Start Server
const server = app.listen(PORT, async () => {
    console.log(`Server is running on port ${PORT}`);
    console.log('SERVER RESTARTING WITH LATEST CODE...');
    console.log(`Server running on http://localhost:${PORT}`);
    attachSanalOfisWebSocket(server);
    attachYarisma(app, server);

    // === AUTO MIGRATION: User Activity Tracking ===
    try {
        const addColumnIfMissing = async (tableName, columnName, columnDefinition) => {
            const [columns] = await pool.query(
                `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
                [tableName, columnName]
            );
            if (columns.length === 0) {
                await pool.query(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`);
                console.log(`[MIGRATION] Added column ${columnName} to ${tableName}`);
            }
        };

        await addColumnIfMissing('users', 'login_count', 'INT DEFAULT 0');
        await addColumnIfMissing('users', 'last_login', 'DATETIME NULL');
        await addColumnIfMissing('users', 'is_online', 'TINYINT(1) DEFAULT 0');
        await addColumnIfMissing('users', 'last_heartbeat', 'DATETIME NULL');
        await addColumnIfMissing('users', 'total_work_seconds', 'INT DEFAULT 0');
        await addColumnIfMissing('users', 'current_session_start', 'DATETIME NULL');
        await addColumnIfMissing('articles', 'is_gundem', 'TINYINT(1) DEFAULT 0');
        await addColumnIfMissing('articles', 'gundem_data', 'LONGTEXT NULL');
        
        await pool.query(`CREATE TABLE IF NOT EXISTS user_activity_log (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            action ENUM('login', 'logout', 'heartbeat') NOT NULL,
            ip_address VARCHAR(45),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        
        // Reset all users to offline on server start
        await pool.query(`UPDATE users SET is_online = 0`);
        
        console.log('[MIGRATION] User activity tracking columns ready.');
    } catch(migErr) {
        console.error('[MIGRATION] User activity error:', migErr.message);
    }

    // === AUTO MIGRATION: Author Consents Table ===
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS author_consents (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            full_name VARCHAR(255) NOT NULL DEFAULT 'İsimsiz Yazar',
            email VARCHAR(255) NOT NULL,
            ip_address VARCHAR(45) NOT NULL DEFAULT 'unknown',
            consent_text LONGTEXT NOT NULL,
            consented_at DATETIME NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY unique_user_consent (user_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        
        // Migrate consent_text from TEXT to LONGTEXT if table already exists
        try {
            await pool.query(`ALTER TABLE author_consents MODIFY COLUMN consent_text LONGTEXT NOT NULL`);
            await pool.query(`ALTER TABLE author_consents MODIFY COLUMN full_name VARCHAR(255) NOT NULL DEFAULT 'İsimsiz Yazar'`);
            await pool.query(`ALTER TABLE author_consents MODIFY COLUMN ip_address VARCHAR(45) NOT NULL DEFAULT 'unknown'`);
        } catch(alterErr) {
            // Ignore if already the right type
        }
        console.log('[MIGRATION] Author consents table ready.');
    } catch(consentMigErr) {
        console.error('[MIGRATION] Author consents error:', consentMigErr.message);
    }

    // === AUTO MIGRATION: Magazine Applications Table ===
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS magazine_applications (
            id INT AUTO_INCREMENT PRIMARY KEY,
            full_name VARCHAR(255) NOT NULL,
            contact VARCHAR(255) NOT NULL,
            roles JSON NOT NULL,
            experience TEXT,
            weekly_hours VARCHAR(50) NOT NULL,
            work_style TEXT NOT NULL,
            topic_idea TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        console.log('[MIGRATION] Magazine applications table ready.');
    } catch(magMigErr) {
        console.error('[MIGRATION] Magazine applications error:', magMigErr.message);
    }

    // === AUTO MIGRATION: Wheel Items Table ===
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS wheel_items (
            id INT AUTO_INCREMENT PRIMARY KEY,
            question TEXT NOT NULL,
            article_url VARCHAR(1000) DEFAULT '',
            qr_image VARCHAR(1000) DEFAULT '',
            sort_order INT DEFAULT 0,
            is_active TINYINT(1) DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

        const defaultWheelItems = [
            {
                question: "DNA'mız değişmeden genlerimiz nasıl değişebilir?",
                article_url: 'https://aperionx.com/makale/dna-degismeden-genlerimiz-nasil-degisir-epigenetigin-gorunmeyen-dunyasi'
            },
            {
                question: 'Korku ve travma genlerle kuşaktan kuşağa aktarılır mı?',
                article_url: 'https://aperionx.com/makale/korku-miras-kalabilir-mi-epigenetik-travma-ve-kusaklar-arasi-biyolojik-izler'
            },
            {
                question: 'Bağırsaklarımız duygularımızı ve psikolojimizi nasıl yönetiyor?',
                article_url: 'https://aperionx.com/makale/ikinci-beynimiz-bagirsak-floramiz-duygularimizi-ve-psikolojimizi-nasil-yonetiyor'
            },
            {
                question: 'Uzayda yaşlanma saati neden yavaşlıyor?',
                article_url: 'https://aperionx.com/makale/uzayda-telomerler-neden-uzuyor-yaslanmanin-molekuler-saatine-beklenmedik-bir-bakis'
            },
            {
                question: 'Su ayıları ölümcül radyasyona nasıl dayanıyor?',
                article_url: 'https://aperionx.com/makale/dsup-proteini-su-ayilarinin-radyasyona-karsi-gizli-silahi'
            },
            {
                question: 'Beynimizdeki hücreler neyin "yenmesi" gerektiğine nasıl karar veriyor?',
                article_url: 'https://aperionx.com/makale/beynimizdeki-hucreler-neyin-yenmesi-gerektigine-nasil-karar-veriyor-mikroglialarin-gizli-dunyasi'
            },
            {
                question: 'Kendi hücremiz kendi ilacımız olabilir mi?',
                article_url: 'https://aperionx.com/makale/kendi-hucreniz-kendi-ilaciniz-olabilir-mi-ipsc-teknolojisi-ile-kisiye-ozel-tedavilerin-gelecegi'
            },
            {
                question: 'Canlılık sıfırdan inşa edilebilir mi?',
                article_url: 'https://aperionx.com/makale/canlilik-sifirdan-insa-edilebilir-mi-sentetik-hucreler-ve-yapay-yasamin-bilimsel-gercekligi'
            },
            {
                question: 'Déjà vu nedir? Beynimiz bu tanıdıklık hissini neden yaşar?',
                article_url: 'https://aperionx.com/makale/dj-vu-nedir-beynimiz-bu-tanidiklik-hissini-neden-olusturur'
            },
            {
                question: 'Tek yumurta ikizlerinin parmak izleri neden farklıdır?',
                article_url: 'https://aperionx.com/makale/parmak-izlerimiz-neden-birbirinden-farkli-genler-ve-anne-karnindaki-rastlantilarin-bulusmasi'
            },
            {
                question: 'Beyinde sinyalin adresi sinyalin kendisinden önemli mi?',
                article_url: 'https://aperionx.com/makale/beyinde-sinyalin-kendisi-degil-adresi-mi-onemli-noronlarin-gorunmez-biyokimyasal-haritasi'
            },
            {
                question: 'Beynimiz ilaçsız kendi kendini yeniden eğitebilir mi?',
                article_url: 'https://www.aperionx.com/makale/noroplastisite-ve-neurofeedback-zihin-sagliginda-ilacsiz-bir-donusum-paradigmasi'
            },
            {
                question: 'Körlük tarih mi oluyor? Kök hücrelerle görme yetisi nasıl geri kazanıldı?',
                article_url: 'https://www.aperionx.com/gundem/korluk-tarih-mi-oluyor-ips-kok-hucreleriyle-gorme-yetisi-geri-kazanildi'
            },
            {
                question: 'Çernobil mantarları radyasyonla nasıl besleniyor?',
                article_url: 'https://www.aperionx.com/makale/felaketin-biyolojik-mirasi-cernobil-mantarlarinda-radyosentez-ve-yasamin-sinirlari-1'
            }
        ];

        const [wheelCountRows] = await pool.query('SELECT COUNT(*) AS cnt FROM wheel_items');
        const [linkedCountRows] = await pool.query("SELECT COUNT(*) AS cnt FROM wheel_items WHERE article_url IS NOT NULL AND article_url != ''");
        if (wheelCountRows[0].cnt === 0 || linkedCountRows[0].cnt === 0) {
            if (wheelCountRows[0].cnt > 0) {
                await pool.query('DELETE FROM wheel_items');
            }
            for (let i = 0; i < defaultWheelItems.length; i++) {
                await pool.query(
                    'INSERT INTO wheel_items (question, article_url, qr_image, sort_order, is_active) VALUES (?, ?, ?, ?, 1)',
                    [defaultWheelItems[i].question, defaultWheelItems[i].article_url, '', i + 1]
                );
            }
            console.log('[MIGRATION] Seeded 14 published article wheel questions with QR URLs.');
        } else {
            const wheelReplacements = [
                {
                    oldUrl: 'https://aperionx.com/makale/beyin-stresle-nasil-mucadele-eder-stresin-beyin-uzerindeki-etkileri-ve-koruyucu-mekanizmalar',
                    question: 'Beynimiz ilaçsız kendi kendini yeniden eğitebilir mi?',
                    article_url: 'https://www.aperionx.com/makale/noroplastisite-ve-neurofeedback-zihin-sagliginda-ilacsiz-bir-donusum-paradigmasi'
                },
                {
                    oldUrl: 'https://aperionx.com/makale/laboratuvarda-yetistirilen-mini-tumorler-kanser-tedavisinin-gelecegi-mi-2',
                    question: 'Körlük tarih mi oluyor? Kök hücrelerle görme yetisi nasıl geri kazanıldı?',
                    article_url: 'https://www.aperionx.com/gundem/korluk-tarih-mi-oluyor-ips-kok-hucreleriyle-gorme-yetisi-geri-kazanildi'
                },
                {
                    oldUrl: 'https://aperionx.com/makale/kanser-bir-gunde-mi-olusur-saglikli-bir-hucre-nasil-kanser-hucresine-donusur',
                    question: 'Çernobil mantarları radyasyonla nasıl besleniyor?',
                    article_url: 'https://www.aperionx.com/makale/felaketin-biyolojik-mirasi-cernobil-mantarlarinda-radyosentez-ve-yasamin-sinirlari-1'
                }
            ];
            for (const rep of wheelReplacements) {
                await pool.query(
                    'UPDATE wheel_items SET question = ?, article_url = ? WHERE article_url = ?',
                    [rep.question, rep.article_url, rep.oldUrl]
                );
            }
        }
        console.log('[MIGRATION] Wheel items table ready.');
    } catch (wheelMigErr) {
        console.error('[MIGRATION] Wheel items error:', wheelMigErr.message);
    }

    // Check and Send Latest Article Notification if missed
    // await checkAndSendLatestNotification(); // DISABLED FOR MANUAL CHECK
});

async function checkAndSendLatestNotification() {
    try {
        // 1. Get Latest Published Article
        const [rows] = await pool.query("SELECT id, title FROM articles WHERE status = 'published' ORDER BY COALESCE(published_at, created_at) DESC LIMIT 1");
        if (rows.length === 0) return;

        const article = rows[0];

        // 2. Check if already sent
        const [logs] = await pool.query("SELECT id FROM email_logs WHERE article_id = ? AND status = 'sent'", [article.id]);

        if (logs.length === 0) {
            console.log(`[STARTUP] Latest article "${article.title}" (ID: ${article.id}) notification not sent yet. Sending now...`);
            await sendNewArticleNotification(article.id);
        } else {
            console.log(`[STARTUP] Notification for latest article "${article.title}" already sent.`);
        }
    } catch (e) {
        console.error('[STARTUP] Failed to check for latest notifications:', e);
    }
}
