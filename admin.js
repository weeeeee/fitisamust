function getApiUrl(endpoint) {
    if (
        window.location.protocol === 'file:' ||
        ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
            window.location.port &&
            window.location.port !== '3001')
    ) {
        return 'http://localhost:3001' + endpoint;
    }
    return endpoint;
}

const DEFAULT_SITE_CONTENT = {
    settings: {
        hero_heading_prefix: 'Unlock the Secrets in',
        hero_heading_highlight: 'The Ultimate Guide',
        hero_description:
            'Everything you need to know, packed into one comprehensive eBook. Purchase now to unlock exclusive member-only access to community and bonus materials.',
        social_twitter: '#',
        social_youtube: '#',
        social_instagram: '#',
        social_discord: '#'
    },
    videos: [
        {
            id: 1,
            title: 'Placeholder Video Title 1',
            description: 'A brief description of what this video covers.',
            video_url: '#',
            sort_order: 1
        },
        {
            id: 2,
            title: 'Placeholder Video Title 2',
            description: 'A brief description of what this video covers.',
            video_url: '#',
            sort_order: 2
        },
        {
            id: 3,
            title: 'Placeholder Video Title 3',
            description: 'A brief description of what this video covers.',
            video_url: '#',
            sort_order: 3
        }
    ],
    blogs: [
        {
            id: 1,
            tag: 'Update',
            title: 'Placeholder Blog Title 1',
            excerpt: 'A short excerpt from the blog post giving readers a taste of the content inside.',
            content:
                'Welcome to our first update! Use the Site Editor tab to write and publish full articles, workout guides, and nutrition deep dives for your readers.',
            author: 'FIT IS A MUST Team',
            created_at: new Date().toISOString()
        },
        {
            id: 2,
            tag: 'Tutorial',
            title: 'Placeholder Blog Title 2',
            excerpt: 'A short excerpt from the blog post giving readers a taste of the content inside.',
            content:
                'Consistency in tracking your daily nutrition and macros is the foundation of sustainable progress. Here is how to make the most of your member dashboard and macro goals.',
            author: 'FIT IS A MUST Team',
            created_at: new Date().toISOString()
        },
        {
            id: 3,
            tag: 'News',
            title: 'Placeholder Blog Title 3',
            excerpt: 'A short excerpt from the blog post giving readers a taste of the content inside.',
            content:
                'Stay tuned for new community challenges, video breakdowns, and exclusive member resources coming soon to FIT IS A MUST.',
            author: 'FIT IS A MUST Team',
            created_at: new Date().toISOString()
        }
    ]
};

let siteContent = JSON.parse(JSON.stringify(DEFAULT_SITE_CONTENT));

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function extractYouTubeId(url) {
    if (!url || url === '#') return null;
    const regExp = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i;
    const match = String(url).match(regExp);
    return match ? match[1] : null;
}

function getAdminPassword() {
    const auth = JSON.parse(sessionStorage.getItem('fitisamust_admin_auth') || 'null');
    return auth && auth.authenticated ? auth.password : null;
}

function saveLocalCache(data) {
    try {
        localStorage.setItem('fitisamust_site_content_cache', JSON.stringify(data));
    } catch (e) {
        console.warn('Could not save cache to localStorage:', e);
    }
}

function getLocalCache() {
    try {
        const raw = localStorage.getItem('fitisamust_site_content_cache');
        if (raw) return JSON.parse(raw);
    } catch (e) {
        // ignore
    }
    return null;
}

function isLocalOfflineEnvironment() {
    return (
        window.location.protocol === 'file:' ||
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1'
    );
}

function isNetworkFailure(err) {
    if (!err || err.isHttpError) return false;
    const msg = String(err.message || '');
    return err instanceof TypeError || msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed');
}

function formatBlogDate(value, options) {
    if (!value) return '';
    const str = String(value).trim();
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)
        ? str.replace(' ', 'T') + 'Z'
        : str;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, options);
}

async function parseApiResponse(res, fallbackError) {
    const raw = await res.text();
    let data = {};
    try {
        data = raw ? JSON.parse(raw) : {};
    } catch (e) {
        const err = new Error(fallbackError || `Server returned an unexpected response (${res.status}).`);
        err.isHttpError = true;
        err.status = res.status;
        throw err;
    }
    if (!res.ok) {
        const err = new Error(data.error || fallbackError || `Request failed (${res.status}).`);
        err.isHttpError = true;
        err.status = res.status;
        throw err;
    }
    return data;
}

function getAdminHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    const adminPassword = getAdminPassword();
    if (adminPassword) {
        headers['X-Admin-Password'] = adminPassword;
    }
    return headers;
}

function applyLoadedSiteContent(data) {
    siteContent = {
        updated_at: Number(data && data.updated_at) || 0,
        settings: { ...DEFAULT_SITE_CONTENT.settings, ...((data && data.settings) || {}) },
        videos: Array.isArray(data && data.videos) ? data.videos : DEFAULT_SITE_CONTENT.videos,
        blogs: Array.isArray(data && data.blogs) ? data.blogs : DEFAULT_SITE_CONTENT.blogs,
        ebook: (data && data.ebook) || { has_ebook: false },
        audiobook: (data && data.audiobook) || { has_audio: false }
    };
    saveLocalCache(siteContent);
    renderVideosList();
    renderBlogsList();
    populateSettingsForm();
    if (typeof renderEbookStatus === 'function') renderEbookStatus();
    if (typeof renderAudiobookStatus === 'function') renderAudiobookStatus();
}

function showToast(message, type = 'success') {
    const toast = document.getElementById('status-toast');
    const text = document.getElementById('status-toast-text');
    if (!toast || !text) return;
    toast.classList.remove('error', 'warning');
    const icon = toast.querySelector('i');
    if (type === 'error') {
        toast.classList.add('error');
        if (icon) icon.className = 'fa-solid fa-circle-exclamation';
    } else if (type === 'warning') {
        toast.classList.add('warning');
        if (icon) icon.className = 'fa-solid fa-triangle-exclamation';
    } else {
        if (icon) icon.className = 'fa-solid fa-circle-check';
    }
    text.textContent = message;
    toast.style.display = 'flex';
    clearTimeout(window.__toastTimer);
    window.__toastTimer = setTimeout(() => {
        toast.style.display = 'none';
    }, type === 'error' ? 5000 : 3200);
}

document.addEventListener('DOMContentLoaded', () => {
    checkAdminGate();
});

function checkAdminGate() {
    const gateModal = document.getElementById('admin-gate-modal');
    const pwd = getAdminPassword();
    if (!pwd) {
        if (gateModal) gateModal.style.display = 'flex';
    } else {
        if (gateModal) gateModal.style.display = 'none';
        loadSiteContent();
        loadAdminMembers();
    }
}

async function handleAdminUnlock(e) {
    e.preventDefault();
    const pwdInput = document.getElementById('gate-admin-password');
    const errorEl = document.getElementById('admin-gate-error');
    const btn = document.getElementById('admin-unlock-btn');
    const password = pwdInput.value;

    errorEl.style.display = 'none';
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Verifying...';

    try {
        const res = await fetch(getApiUrl('/api/admin/verify'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Invalid admin password.');
        if (!data.success) {
            throw new Error(data.error || 'Invalid admin password.');
        }

        sessionStorage.setItem(
            'fitisamust_admin_auth',
            JSON.stringify({ authenticated: true, password })
        );
        pwdInput.value = '';
        document.getElementById('admin-gate-modal').style.display = 'none';
        loadSiteContent();
        loadAdminMembers();
    } catch (err) {
        // Offline / local fallback check only when running locally and backend is unreachable
        const customLocalPwd = localStorage.getItem('fitisamust_local_admin_pwd') || 'Password123!';
        if (isLocalOfflineEnvironment() && isNetworkFailure(err)) {
            if (password === customLocalPwd) {
                sessionStorage.setItem(
                    'fitisamust_admin_auth',
                    JSON.stringify({ authenticated: true, password })
                );
                pwdInput.value = '';
                document.getElementById('admin-gate-modal').style.display = 'none';
                loadSiteContent();
                return;
            }
        }
        errorEl.textContent = err.message || 'Invalid admin password.';
        errorEl.style.display = 'block';
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-key"></i> Unlock Site Editor';
    }
}

function lockAdminEditor(e) {
    if (e) e.preventDefault();
    sessionStorage.removeItem('fitisamust_admin_auth');
    const gateModal = document.getElementById('admin-gate-modal');
    if (gateModal) gateModal.style.display = 'flex';
}

function switchEditorTab(tabName) {
    document.querySelectorAll('.editor-tab').forEach((btn) => btn.classList.remove('active'));
    document.querySelectorAll('.editor-panel').forEach((panel) => panel.classList.remove('active'));

    const activeBtn = document.getElementById(`tab-btn-${tabName}`);
    const activePanel = document.getElementById(`panel-${tabName}`);
    if (activeBtn) activeBtn.classList.add('active');
    if (activePanel) activePanel.classList.add('active');
    if (tabName === 'members') loadAdminMembers();
}

async function loadSiteContent() {
    try {
        const res = await fetch(getApiUrl(`/api/site-content?_=${Date.now()}`), {
            cache: 'no-store'
        });
        if (res.ok) {
            const data = await res.json();
            applyLoadedSiteContent(data);
            return;
        }
        const cached = getLocalCache();
        if (cached) siteContent = cached;
    } catch (err) {
        const cached = getLocalCache();
        if (cached) siteContent = cached;
    }

    renderVideosList();
    renderBlogsList();
    populateSettingsForm();
}

// --- VIDEOS MANAGER ---

function updateVideoPreview() {
    const url = document.getElementById('video-url').value.trim();
    const previewBox = document.getElementById('video-thumb-preview');
    const ytId = extractYouTubeId(url);
    if (ytId) {
        previewBox.innerHTML = `<img src="https://img.youtube.com/vi/${ytId}/hqdefault.jpg" alt="YouTube Thumbnail Preview" />`;
    } else if (url && url !== '#') {
        previewBox.innerHTML = `<span style="color: #60a5fa;"><i class="fa-solid fa-link"></i> External Video Link: ${escapeHtml(url)}</span>`;
    } else {
        previewBox.innerHTML = `<span><i class="fa-brands fa-youtube"></i> YouTube thumbnail preview will appear here</span>`;
    }
}

function renderVideosList() {
    const container = document.getElementById('admin-videos-list');
    const badge = document.getElementById('video-count-badge');
    const videos = siteContent.videos || [];
    if (badge) badge.textContent = videos.length;

    if (videos.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 35px 15px; color: #94a3b8; border: 1px dashed rgba(255,255,255,0.1); border-radius: 12px;">
                <i class="fa-brands fa-youtube" style="font-size: 2rem; margin-bottom: 10px; color: #64748b;"></i>
                <p>No videos added yet. Use the form on the left to add your first video.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = videos
        .map((v) => {
            const ytId = extractYouTubeId(v.video_url);
            const thumbHtml = ytId
                ? `<img src="https://img.youtube.com/vi/${ytId}/mqdefault.jpg" alt="${escapeHtml(v.title)}" style="width: 110px; height: 66px; object-fit: cover; border-radius: 8px; flex-shrink: 0; border: 1px solid rgba(255,255,255,0.1);" />`
                : `<div style="width: 110px; height: 66px; background: #0f172a; border-radius: 8px; display: flex; align-items: center; justify-content: center; color: #ef4444; font-size: 1.6rem; flex-shrink: 0; border: 1px solid rgba(255,255,255,0.08);"><i class="fa-brands fa-youtube"></i></div>`;

            return `
            <div class="item-list-card">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 15px;">
                    <div style="display: flex; gap: 14px; align-items: flex-start; flex: 1; min-width: 0;">
                        ${thumbHtml}
                        <div style="min-width: 0; flex: 1;">
                            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                                <span style="font-size: 0.72rem; background: rgba(96, 165, 250, 0.15); color: #60a5fa; padding: 2px 8px; border-radius: 12px; font-weight: 700;">#${v.sort_order || 1}</span>
                                <h4 style="margin: 0; color: #fff; font-size: 1.02rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(v.title)}</h4>
                            </div>
                            <p style="margin: 0 0 6px 0; color: #94a3b8; font-size: 0.86rem; line-height: 1.4;">${escapeHtml(v.description)}</p>
                            <div style="font-size: 0.78rem; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                                <i class="fa-solid fa-link"></i> ${escapeHtml(v.video_url || '#')}
                            </div>
                        </div>
                    </div>
                    <div class="item-actions">
                        <button class="action-btn" onclick="startEditVideo(${v.id})" title="Edit Video">
                            <i class="fa-solid fa-pen"></i> Edit
                        </button>
                        <button class="action-btn delete" onclick="handleDeleteVideo(${v.id})" title="Delete Video">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </div>
                </div>
            </div>
        `;
        })
        .join('');
}

function startEditVideo(id) {
    const video = (siteContent.videos || []).find((v) => Number(v.id) === Number(id));
    if (!video) return;

    document.getElementById('edit-video-id').value = video.id;
    document.getElementById('video-title').value = video.title;
    document.getElementById('video-url').value = video.video_url || '#';
    document.getElementById('video-description').value = video.description;
    document.getElementById('video-order').value = video.sort_order || 1;

    document.getElementById('video-form-heading').innerHTML =
        '<i class="fa-solid fa-pen-to-square" style="color: #60a5fa;"></i> Edit Video';
    document.getElementById('save-video-btn').innerHTML =
        '<i class="fa-solid fa-floppy-disk"></i> Update Video';
    document.getElementById('cancel-video-btn').style.display = 'inline-flex';
    updateVideoPreview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetVideoForm() {
    document.getElementById('video-editor-form').reset();
    document.getElementById('edit-video-id').value = '';
    document.getElementById('video-order').value = (siteContent.videos?.length || 0) + 1;
    document.getElementById('video-form-heading').innerHTML =
        '<i class="fa-brands fa-youtube" style="color: #ef4444;"></i> Add New Video';
    document.getElementById('save-video-btn').innerHTML =
        '<i class="fa-solid fa-floppy-disk"></i> Save Video';
    document.getElementById('cancel-video-btn').style.display = 'none';
    updateVideoPreview();
}

async function handleSaveVideo(e) {
    e.preventDefault();
    const editId = document.getElementById('edit-video-id').value;
    const title = document.getElementById('video-title').value.trim();
    const video_url = document.getElementById('video-url').value.trim() || '#';
    const description = document.getElementById('video-description').value.trim();
    const sort_order = Number(document.getElementById('video-order').value) || 1;
    const adminPassword = getAdminPassword();

    const payload = { adminPassword, title, video_url, description, sort_order };

    try {
        const endpoint = editId ? `/api/admin/videos/${editId}` : '/api/admin/videos';
        const method = editId ? 'PUT' : 'POST';
        const res = await fetch(getApiUrl(endpoint), {
            method,
            headers: getAdminHeaders(),
            body: JSON.stringify(payload),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to save video.');

        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        resetVideoForm();
        showToast(editId ? 'Video updated!' : 'New video added!');
    } catch (err) {
        if (isLocalOfflineEnvironment() && isNetworkFailure(err)) {
            if (editId) {
                const idx = siteContent.videos.findIndex((v) => Number(v.id) === Number(editId));
                if (idx !== -1) {
                    siteContent.videos[idx] = { ...siteContent.videos[idx], title, video_url, description, sort_order };
                }
            } else {
                siteContent.videos.push({
                    id: Date.now(),
                    title,
                    video_url,
                    description,
                    sort_order
                });
            }
            saveLocalCache(siteContent);
            renderVideosList();
            resetVideoForm();
            showToast('Saved locally only (local server offline).', 'warning');
            return;
        }
        console.error('Error saving video:', err);
        showToast(err.message || 'Failed to save video.', 'error');
    }
}

async function handleDeleteVideo(id) {
    if (!confirm('Are you sure you want to delete this video from the site?')) return;
    const adminPassword = getAdminPassword();

    try {
        const res = await fetch(getApiUrl(`/api/admin/videos/${id}`), {
            method: 'DELETE',
            headers: getAdminHeaders(),
            body: JSON.stringify({ adminPassword }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to delete video.');
        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        showToast('Video removed!');
    } catch (err) {
        if (isLocalOfflineEnvironment() && isNetworkFailure(err)) {
            siteContent.videos = (siteContent.videos || []).filter((v) => Number(v.id) !== Number(id));
            saveLocalCache(siteContent);
            renderVideosList();
            showToast('Removed locally only (local server offline).', 'warning');
            return;
        }
        console.error('Error deleting video:', err);
        showToast(err.message || 'Failed to delete video.', 'error');
    }
}

// --- BLOG POSTS MANAGER ---

function renderBlogsList() {
    const container = document.getElementById('admin-blogs-list');
    const badge = document.getElementById('blog-count-badge');
    const blogs = siteContent.blogs || [];
    if (badge) badge.textContent = blogs.length;

    if (blogs.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 35px 15px; color: #94a3b8; border: 1px dashed rgba(255,255,255,0.1); border-radius: 12px;">
                <i class="fa-solid fa-newspaper" style="font-size: 2rem; margin-bottom: 10px; color: #64748b;"></i>
                <p>No blog posts published yet. Write your first post on the left!</p>
            </div>
        `;
        return;
    }

    container.innerHTML = blogs
        .map((b) => {
            const dateStr = formatBlogDate(b.created_at, {
                month: 'short',
                day: 'numeric',
                year: 'numeric'
            });

            return `
            <div class="item-list-card">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 15px;">
                    <div style="flex: 1; min-width: 0;">
                        <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 6px; flex-wrap: wrap;">
                            <span class="tag" style="margin-bottom: 0; padding: 3px 10px; font-size: 0.74rem;">${escapeHtml(b.tag || 'Update')}</span>
                            <span style="color: #64748b; font-size: 0.78rem;">${escapeHtml(b.author || 'FIT IS A MUST Team')} ${dateStr ? '&bull; ' + dateStr : ''}</span>
                        </div>
                        <h4 style="margin: 0 0 6px 0; color: #fff; font-size: 1.05rem;">${escapeHtml(b.title)}</h4>
                        <p style="margin: 0; color: #94a3b8; font-size: 0.86rem; line-height: 1.45;">${escapeHtml(b.excerpt)}</p>
                    </div>
                    <div class="item-actions">
                        <button class="action-btn" onclick="previewBlogPost(${Number(b.id)})" title="Preview Full Article">
                            <i class="fa-solid fa-eye"></i>
                        </button>
                        <button class="action-btn" onclick="startEditBlog(${Number(b.id)})" title="Edit Blog Post">
                            <i class="fa-solid fa-pen"></i> Edit
                        </button>
                        <button class="action-btn delete" onclick="handleDeleteBlog(${Number(b.id)})" title="Delete Blog Post">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </div>
                </div>
            </div>
        `;
        })
        .join('');
}

function startEditBlog(id) {
    const blog = (siteContent.blogs || []).find((b) => Number(b.id) === Number(id));
    if (!blog) return;

    document.getElementById('edit-blog-id').value = blog.id;
    document.getElementById('blog-tag').value = blog.tag || 'Update';
    document.getElementById('blog-author').value = blog.author || 'FIT IS A MUST Team';
    document.getElementById('blog-title').value = blog.title;
    document.getElementById('blog-excerpt').value = blog.excerpt;
    document.getElementById('blog-content').value = blog.content || blog.excerpt;

    document.getElementById('blog-form-heading').innerHTML =
        '<i class="fa-solid fa-pen-to-square" style="color: #60a5fa;"></i> Edit Blog Post';
    document.getElementById('save-blog-btn').innerHTML =
        '<i class="fa-solid fa-floppy-disk"></i> Update Blog Post';
    document.getElementById('cancel-blog-btn').style.display = 'inline-flex';
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetBlogForm() {
    document.getElementById('blog-editor-form').reset();
    document.getElementById('edit-blog-id').value = '';
    document.getElementById('blog-tag').value = 'Update';
    document.getElementById('blog-author').value = 'FIT IS A MUST Team';
    document.getElementById('blog-form-heading').innerHTML =
        '<i class="fa-solid fa-pen-nib" style="color: #38bdf8;"></i> Write New Blog Post';
    document.getElementById('save-blog-btn').innerHTML =
        '<i class="fa-solid fa-paper-plane"></i> Publish Blog Post';
    document.getElementById('cancel-blog-btn').style.display = 'none';
}

async function handleSaveBlog(e) {
    e.preventDefault();
    const editId = document.getElementById('edit-blog-id').value;
    const tag = document.getElementById('blog-tag').value.trim() || 'Update';
    const author = document.getElementById('blog-author').value.trim() || 'FIT IS A MUST Team';
    const title = document.getElementById('blog-title').value.trim();
    const excerpt = document.getElementById('blog-excerpt').value.trim();
    const content = document.getElementById('blog-content').value.trim();
    const adminPassword = getAdminPassword();

    const payload = { adminPassword, tag, author, title, excerpt, content };

    try {
        const endpoint = editId ? `/api/admin/blogs/${editId}` : '/api/admin/blogs';
        const method = editId ? 'PUT' : 'POST';
        const res = await fetch(getApiUrl(endpoint), {
            method,
            headers: getAdminHeaders(),
            body: JSON.stringify(payload),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to save blog post.');

        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        resetBlogForm();
        showToast(editId ? 'Blog post updated!' : 'Blog post published!');
    } catch (err) {
        if (isLocalOfflineEnvironment() && isNetworkFailure(err)) {
            if (editId) {
                const idx = siteContent.blogs.findIndex((b) => Number(b.id) === Number(editId));
                if (idx !== -1) {
                    siteContent.blogs[idx] = { ...siteContent.blogs[idx], tag, author, title, excerpt, content };
                }
            } else {
                siteContent.blogs.unshift({
                    id: Date.now(),
                    tag,
                    author,
                    title,
                    excerpt,
                    content,
                    created_at: new Date().toISOString()
                });
            }
            saveLocalCache(siteContent);
            renderBlogsList();
            resetBlogForm();
            showToast('Saved locally only (local server offline).', 'warning');
            return;
        }
        console.error('Error saving blog post:', err);
        showToast(err.message || 'Failed to save blog post.', 'error');
    }
}

async function handleDeleteBlog(id) {
    if (!confirm('Are you sure you want to delete this blog post?')) return;
    const adminPassword = getAdminPassword();

    try {
        const res = await fetch(getApiUrl(`/api/admin/blogs/${id}`), {
            method: 'DELETE',
            headers: getAdminHeaders(),
            body: JSON.stringify({ adminPassword }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to delete blog post.');
        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        showToast('Blog post deleted!');
    } catch (err) {
        if (isLocalOfflineEnvironment() && isNetworkFailure(err)) {
            siteContent.blogs = (siteContent.blogs || []).filter((b) => Number(b.id) !== Number(id));
            saveLocalCache(siteContent);
            renderBlogsList();
            showToast('Deleted locally only (local server offline).', 'warning');
            return;
        }
        console.error('Error deleting blog post:', err);
        showToast(err.message || 'Failed to delete blog post.', 'error');
    }
}

function previewBlogPost(id) {
    const blog = (siteContent.blogs || []).find((b) => Number(b.id) === Number(id));
    if (!blog) return;

    document.getElementById('preview-blog-tag').textContent = blog.tag || 'Update';
    document.getElementById('preview-blog-title').textContent = blog.title;
    const dateStr = formatBlogDate(blog.created_at, {
        month: 'long',
        day: 'numeric',
        year: 'numeric'
    });
    document.getElementById('preview-blog-meta').textContent = `By ${blog.author || 'FIT IS A MUST Team'}${dateStr ? ' • ' + dateStr : ''}`;
    document.getElementById('preview-blog-body').textContent = blog.content || blog.excerpt;
    document.getElementById('blog-preview-modal').style.display = 'flex';
}

function closeBlogPreviewModal() {
    document.getElementById('blog-preview-modal').style.display = 'none';
}

// --- HERO & SOCIAL SETTINGS ---

function populateSettingsForm() {
    const s = siteContent.settings || {};
    document.getElementById('setting-hero-prefix').value = s.hero_heading_prefix || 'Unlock the Secrets in';
    document.getElementById('setting-hero-highlight').value = s.hero_heading_highlight || 'The Ultimate Guide';
    document.getElementById('setting-hero-desc').value =
        s.hero_description ||
        'Everything you need to know, packed into one comprehensive eBook. Purchase now to unlock exclusive member-only access to community and bonus materials.';
    document.getElementById('setting-social-twitter').value = s.social_twitter || '#';
    document.getElementById('setting-social-youtube').value = s.social_youtube || '#';
    document.getElementById('setting-social-instagram').value = s.social_instagram || '#';
    document.getElementById('setting-social-discord').value = s.social_discord || '#';
}

async function handleSaveSettings(e) {
    e.preventDefault();
    const settings = {
        hero_heading_prefix: document.getElementById('setting-hero-prefix').value.trim(),
        hero_heading_highlight: document.getElementById('setting-hero-highlight').value.trim(),
        hero_description: document.getElementById('setting-hero-desc').value.trim(),
        social_twitter: document.getElementById('setting-social-twitter').value.trim() || '#',
        social_youtube: document.getElementById('setting-social-youtube').value.trim() || '#',
        social_instagram: document.getElementById('setting-social-instagram').value.trim() || '#',
        social_discord: document.getElementById('setting-social-discord').value.trim() || '#'
    };
    const adminPassword = getAdminPassword();

    try {
        const res = await fetch(getApiUrl('/api/admin/settings'), {
            method: 'PUT',
            headers: getAdminHeaders(),
            body: JSON.stringify({ adminPassword, settings }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to update settings.');

        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        showToast('Site settings saved!');
    } catch (err) {
        if (isLocalOfflineEnvironment() && isNetworkFailure(err)) {
            siteContent.settings = { ...siteContent.settings, ...settings };
            saveLocalCache(siteContent);
            showToast('Saved locally only (local server offline).', 'warning');
            return;
        }
        console.error('Error saving settings:', err);
        showToast(err.message || 'Failed to update settings.', 'error');
    }
}

// --- CHANGE ADMIN PASSWORD ---

async function handleChangeAdminPassword(e) {
    e.preventDefault();
    const currentPassword = document.getElementById('current-admin-pwd').value;
    const newPassword = document.getElementById('new-admin-pwd').value;
    const confirmPassword = document.getElementById('confirm-admin-pwd').value;
    const msgEl = document.getElementById('pwd-change-msg');

    msgEl.style.display = 'none';

    if (newPassword !== confirmPassword) {
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(239, 68, 68, 0.18)';
        msgEl.style.color = '#f87171';
        msgEl.textContent = 'New passwords do not match.';
        return;
    }

    try {
        const res = await fetch(getApiUrl('/api/admin/change-password'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword, newPassword }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to change password.');

        sessionStorage.setItem(
            'fitisamust_admin_auth',
            JSON.stringify({ authenticated: true, password: newPassword })
        );
        localStorage.setItem('fitisamust_local_admin_pwd', newPassword);

        document.getElementById('change-admin-pwd-form').reset();
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(16, 185, 129, 0.18)';
        msgEl.style.color = '#34d399';
        msgEl.textContent = data.message || 'Master admin password updated!';
        showToast('Admin password updated!');
    } catch (err) {
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(239, 68, 68, 0.18)';
        msgEl.style.color = '#f87171';
        msgEl.textContent = err.message || 'Failed to update password.';
    }
}

async function handleTestEmail(e) {
    e.preventDefault();
    const to = document.getElementById('test-email-to').value.trim();
    const msgEl = document.getElementById('test-email-msg');
    const btn = document.getElementById('test-email-btn');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending...';
    msgEl.style.display = 'none';

    try {
        const res = await fetch(getApiUrl('/api/admin/test-email'), {
            method: 'POST',
            headers: getAdminHeaders(),
            body: JSON.stringify({ to }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to send test email.');
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(16, 185, 129, 0.18)';
        msgEl.style.color = '#34d399';
        msgEl.textContent = data.message || `Test email sent to ${to}!`;
    } catch (err) {
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(239, 68, 68, 0.18)';
        msgEl.style.color = '#f87171';
        msgEl.textContent = err.message || 'Test email failed.';
    } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
    }
}

// --- eBOOK MANAGER ---

function renderEbookStatus() {
    const box = document.getElementById('ebook-status-box');
    const titleInput = document.getElementById('ebook-title');
    const urlInput = document.getElementById('ebook-external-url');
    if (!box) return;

    const ebook = siteContent.ebook || { has_ebook: false };
    if (titleInput && ebook.title) titleInput.value = ebook.title;
    if (urlInput) urlInput.value = ebook.external_url || '';

    if (!ebook.has_ebook) {
        box.innerHTML = `
            <div style="padding: 18px; border-radius: 10px; background: rgba(245, 158, 11, 0.1); border: 1px dashed rgba(245, 158, 11, 0.4); color: #fbbf24;">
                <i class="fa-solid fa-circle-exclamation"></i> No eBook is currently loaded. Upload a PDF/EPUB or paste a link on the left to make it available in the Member Portal.
            </div>
        `;
        return;
    }

    const sizeMb = ebook.file_size ? ` (${(ebook.file_size / (1024 * 1024)).toFixed(2)} MB)` : '';
    const sourceLabel = ebook.source_type === 'upload'
        ? `Uploaded file: <strong>${escapeHtml(ebook.filename || 'ebook.pdf')}</strong>${sizeMb}`
        : `External link: <a href="${escapeHtml(ebook.external_url || '#')}" target="_blank" style="color: #38bdf8; word-break: break-all;">${escapeHtml(ebook.external_url || '')}</a>`;
    const adminPassword = encodeURIComponent(getAdminPassword() || '');
    const testUrl = ebook.source_type === 'upload'
        ? getApiUrl(`/api/ebook/download?adminPassword=${adminPassword}&view=1`)
        : ebook.external_url;

    box.innerHTML = `
        <div style="padding: 18px; border-radius: 10px; background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.35); margin-bottom: 16px;">
            <div style="color: #34d399; font-weight: 700; margin-bottom: 8px;">
                <i class="fa-solid fa-circle-check"></i> eBook Live for Members
            </div>
            <div style="color: #fff; font-size: 1.05rem; font-weight: 600; margin-bottom: 6px;">${escapeHtml(ebook.title || 'FIT IS A MUST - The Ultimate Guide')}</div>
            <div style="color: #cbd5e1; font-size: 0.88rem; line-height: 1.5;">${sourceLabel}</div>
        </div>
        <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <a href="${escapeHtml(testUrl)}" target="_blank" class="btn btn-outline btn-sm">
                <i class="fa-solid fa-eye"></i> Test Open / Download
            </a>
            <button type="button" onclick="handleRemoveEbook()" class="btn btn-outline btn-sm" style="border-color: #f87171; color: #f87171;">
                <i class="fa-solid fa-trash"></i> Remove eBook
            </button>
        </div>
    `;
}

function clearSelectedFile(kind) {
    const input = document.getElementById(`${kind}-file-input`);
    const btn = document.getElementById(`clear-${kind}-file-btn`);
    if (input) input.value = '';
    if (btn) btn.style.display = 'none';
}

function handleFileInputChange(kind) {
    const input = document.getElementById(`${kind}-file-input`);
    const btn = document.getElementById(`clear-${kind}-file-btn`);
    const file = input && input.files && input.files[0];
    if (btn) btn.style.display = file ? 'inline-flex' : 'none';
    if (file && file.size > 4 * 1024 * 1024) {
        showToast('File exceeds 4 MB limit. Cleared selection — paste an external URL below instead.', 'error');
        clearSelectedFile(kind);
    }
}

function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = String(reader.result || '');
            const commaIdx = result.indexOf(',');
            resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
    });
}

async function handleSaveEbook(e) {
    e.preventDefault();
    const title = document.getElementById('ebook-title').value.trim();
    const fileInput = document.getElementById('ebook-file-input');
    const externalUrl = document.getElementById('ebook-external-url').value.trim();
    const file = fileInput && fileInput.files && fileInput.files[0];

    if (!file && !externalUrl) {
        showToast('Select a file to upload or enter an external URL.', 'error');
        return;
    }
    if (file && file.size > 4 * 1024 * 1024) {
        clearSelectedFile('ebook');
        showToast('File exceeds 4 MB limit. Host it on Google Drive/Dropbox and paste the link below.', 'error');
        return;
    }

    const btn = document.getElementById('save-ebook-btn');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving eBook...';

    try {
        let payload = {
            adminPassword: getAdminPassword(),
            title,
            externalUrl: file ? '' : externalUrl
        };

        if (file) {
            payload.filename = file.name;
            payload.mimeType = file.type || 'application/pdf';
            payload.fileDataBase64 = await readFileAsBase64(file);
        }

        const res = await fetch(getApiUrl('/api/admin/ebook'), {
            method: 'POST',
            headers: getAdminHeaders(),
            body: JSON.stringify(payload),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to save eBook.');

        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        if (fileInput) fileInput.value = '';
        clearSelectedFile('ebook');
        showToast('eBook saved and live for members!');
    } catch (err) {
        console.error('Error saving eBook:', err);
        showToast(err.message || 'Failed to save eBook.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}


async function handleRemoveEbook() {
    if (!confirm('Remove the eBook from the Member Portal?')) return;
    try {
        const res = await fetch(getApiUrl('/api/admin/ebook'), {
            method: 'DELETE',
            headers: getAdminHeaders(),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to remove eBook.');
        clearSelectedFile('ebook');
        const urlInput = document.getElementById('ebook-external-url');
        if (urlInput) urlInput.value = '';
        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        showToast('eBook removed.');
    } catch (err) {
        showToast(err.message || 'Failed to remove eBook.', 'error');
    }
}

// --- MP3 AUDIO MANAGER ---

function renderAudiobookStatus() {
    const box = document.getElementById('audiobook-status-box');
    const titleInput = document.getElementById('audiobook-title');
    const urlInput = document.getElementById('audiobook-external-url');
    if (!box) return;

    const audio = siteContent.audiobook || { has_audio: false };
    if (titleInput && audio.title) titleInput.value = audio.title;
    if (urlInput) urlInput.value = audio.external_url || '';

    if (!audio.has_audio) {
        box.innerHTML = `
            <div style="padding: 18px; border-radius: 10px; background: rgba(168, 85, 247, 0.1); border: 1px dashed rgba(168, 85, 247, 0.4); color: #d8b4fe;">
                <i class="fa-solid fa-circle-exclamation"></i> No MP3 audio is currently loaded. Upload an MP3 or paste an audio link on the left.
            </div>
        `;
        return;
    }

    const sizeMb = audio.file_size ? ` (${(audio.file_size / (1024 * 1024)).toFixed(2)} MB)` : '';
    const sourceLabel = audio.source_type === 'upload'
        ? `Uploaded MP3: <strong>${escapeHtml(audio.filename || 'audio.mp3')}</strong>${sizeMb}`
        : `External link: <a href="${escapeHtml(audio.external_url || '#')}" target="_blank" style="color: #38bdf8; word-break: break-all;">${escapeHtml(audio.external_url || '')}</a>`;
    const adminPassword = encodeURIComponent(getAdminPassword() || '');
    const streamUrl = audio.source_type === 'upload'
        ? getApiUrl(`/api/audiobook/stream?adminPassword=${adminPassword}`)
        : audio.external_url;

    box.innerHTML = `
        <div style="padding: 18px; border-radius: 10px; background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.35); margin-bottom: 16px;">
            <div style="color: #34d399; font-weight: 700; margin-bottom: 8px;">
                <i class="fa-solid fa-circle-check"></i> MP3 Audio Live for Members
            </div>
            <div style="color: #fff; font-size: 1.05rem; font-weight: 600; margin-bottom: 6px;">${escapeHtml(audio.title || 'FIT IS A MUST - Audio Companion')}</div>
            <div style="color: #cbd5e1; font-size: 0.88rem; line-height: 1.5; margin-bottom: 12px;">${sourceLabel}</div>
            <audio controls style="width: 100%; height: 38px;" src="${escapeHtml(streamUrl)}"></audio>
        </div>
        <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <button type="button" onclick="handleRemoveAudiobook()" class="btn btn-outline btn-sm" style="border-color: #f87171; color: #f87171;">
                <i class="fa-solid fa-trash"></i> Remove MP3 Audio
            </button>
        </div>
    `;
}

async function handleSaveAudiobook(e) {
    e.preventDefault();
    const title = document.getElementById('audiobook-title').value.trim();
    const fileInput = document.getElementById('audiobook-file-input');
    const externalUrl = document.getElementById('audiobook-external-url').value.trim();
    const file = fileInput && fileInput.files && fileInput.files[0];

    if (!file && !externalUrl) {
        showToast('Select an MP3 file to upload or enter an audio URL.', 'error');
        return;
    }
    if (file && file.size > 4 * 1024 * 1024) {
        clearSelectedFile('audiobook');
        showToast('MP3 exceeds 4 MB limit. Host it externally and paste the link below.', 'error');
        return;
    }

    const btn = document.getElementById('save-audiobook-btn');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving MP3...';

    try {
        let payload = {
            adminPassword: getAdminPassword(),
            title,
            externalUrl: file ? '' : externalUrl
        };

        if (file) {
            payload.filename = file.name;
            payload.mimeType = file.type || 'audio/mpeg';
            payload.fileDataBase64 = await readFileAsBase64(file);
        }

        const res = await fetch(getApiUrl('/api/admin/audiobook'), {
            method: 'POST',
            headers: getAdminHeaders(),
            body: JSON.stringify(payload),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to save MP3 audio.');

        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        if (fileInput) fileInput.value = '';
        clearSelectedFile('audiobook');
        showToast('MP3 audio saved and live for members!');
    } catch (err) {
        console.error('Error saving MP3 audio:', err);
        showToast(err.message || 'Failed to save MP3 audio.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}


async function handleRemoveAudiobook() {
    if (!confirm('Remove the MP3 audio from the Member Portal?')) return;
    try {
        const res = await fetch(getApiUrl('/api/admin/audiobook'), {
            method: 'DELETE',
            headers: getAdminHeaders(),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to remove MP3 audio.');
        clearSelectedFile('audiobook');
        const urlInput = document.getElementById('audiobook-external-url');
        if (urlInput) urlInput.value = '';
        if (data.siteContent) {
            applyLoadedSiteContent(data.siteContent);
        } else {
            await loadSiteContent();
        }
        showToast('MP3 audio removed.');
    } catch (err) {
        showToast(err.message || 'Failed to remove MP3 audio.', 'error');
    }
}

// --- 1-CLICK DATABASE.SQLITE IMPORT ---

function loadSqlJsLibrary() {
    if (window.initSqlJs) return Promise.resolve(window.initSqlJs);
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/sql-wasm.js';
        script.onload = () => resolve(window.initSqlJs);
        script.onerror = () => reject(new Error('Failed to load SQLite reader library from CDN.'));
        document.head.appendChild(script);
    });
}

async function handleImportDatabase(e) {
    e.preventDefault();
    const fileInput = document.getElementById('sqlite-import-file');
    const file = fileInput && fileInput.files && fileInput.files[0];
    const statusBox = document.getElementById('import-db-status');
    const btn = document.getElementById('import-db-btn');

    if (!file) {
        showToast('Please select your database.sqlite file first.', 'error');
        return;
    }

    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Importing...';
    statusBox.style.display = 'block';
    statusBox.innerHTML = '<div>Reading <strong>' + escapeHtml(file.name) + '</strong>...</div>';

    const logLine = (html) => {
        statusBox.innerHTML += `<div>${html}</div>`;
        statusBox.scrollTop = statusBox.scrollHeight;
    };

    try {
        const initSqlJs = await loadSqlJsLibrary();
        const SQL = await initSqlJs({
            locateFile: (f) => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/${f}`
        });
        const buf = new Uint8Array(await file.arrayBuffer());
        const sqliteDb = new SQL.Database(buf);

        const tables = [
            'members',
            'intake_profiles',
            'goals',
            'food_logs',
            'weight_logs',
            'member_integrations',
            'forum_threads',
            'forum_replies',
            'site_settings',
            'site_videos',
            'site_blogs',
            'global_foods'
        ];

        const CHUNK_SIZE = 250;
        for (const table of tables) {
            let result;
            try {
                result = sqliteDb.exec(`SELECT * FROM "${table}"`);
            } catch {
                logLine(`<span style="color:#94a3b8;">• ${table}: not in file (skipped)</span>`);
                continue;
            }
            if (!result || result.length === 0 || result[0].values.length === 0) {
                logLine(`<span style="color:#94a3b8;">• ${table}: 0 rows (skipped)</span>`);
                continue;
            }

            const { columns, values } = result[0];
            const rows = values.map((vals) => {
                const obj = {};
                columns.forEach((col, i) => {
                    obj[col] = vals[i];
                });
                return obj;
            });

            let lastTotal = rows.length;
            for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
                const chunk = rows.slice(i, i + CHUNK_SIZE);
                const res = await fetch(getApiUrl('/api/admin/import-database'), {
                    method: 'POST',
                    headers: getAdminHeaders(),
                    body: JSON.stringify({ table, rows: chunk }),
                    cache: 'no-store'
                });
                const data = await parseApiResponse(res, `Failed to import ${table}.`);
                lastTotal = data.total;
            }
            logLine(`<span style="color:#34d399;">✓ ${table}: imported ${rows.length} rows (Turso total: ${lastTotal})</span>`);
        }

        sqliteDb.close();
        await loadSiteContent();
        logLine('<div style="margin-top:8px; color:#38bdf8; font-weight:700;">All done! Your members can now log in.</div>');
        loadAdminMembers();
        showToast('Database imported to Turso!');
    } catch (err) {
        console.error('Database import error:', err);
        logLine(`<span style="color:#f87171;">✗ Error: ${escapeHtml(err.message)}</span>`);
        showToast(err.message || 'Database import failed.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}

// --- MEMBERS LIST & RESEND WELCOME EMAIL ---

let adminMembersCache = [];

async function loadAdminMembers() {
    const listEl = document.getElementById('admin-members-list');
    if (!getAdminPassword()) return;
    try {
        const res = await fetch(getApiUrl(`/api/admin/members?_=${Date.now()}`), {
            headers: getAdminHeaders(),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to load members.');
        adminMembersCache = Array.isArray(data.members) ? data.members : [];
        renderMembersList();
    } catch (err) {
        if (listEl) {
            listEl.innerHTML = `<p style="color: #f87171; text-align: center; padding: 20px 0;">${escapeHtml(err.message || 'Could not load members.')}</p>`;
        }
    }
}

function renderMembersList() {
    const listEl = document.getElementById('admin-members-list');
    const badgeEl = document.getElementById('member-count-badge');
    const searchEl = document.getElementById('member-search-input');
    if (badgeEl) badgeEl.textContent = adminMembersCache.length;
    if (!listEl) return;

    const q = (searchEl ? searchEl.value : '').trim().toLowerCase();
    const filtered = q
        ? adminMembersCache.filter((m) =>
            String(m.name || '').toLowerCase().includes(q) ||
            String(m.email || '').toLowerCase().includes(q)
        )
        : adminMembersCache;

    if (filtered.length === 0) {
        listEl.innerHTML = '<p style="color: #94a3b8; text-align: center; padding: 24px 0;">No members found.</p>';
        return;
    }

    listEl.innerHTML = filtered.map((m) => {
        const dateStr = formatBlogDate(m.purchase_date, { month: 'short', day: 'numeric', year: 'numeric' });
        const statusBadge = m.requires_password_change
            ? '<span style="font-size:0.72rem; padding:2px 8px; border-radius:999px; background:rgba(245,158,11,0.18); color:#fbbf24;">Temp Password</span>'
            : '<span style="font-size:0.72rem; padding:2px 8px; border-radius:999px; background:rgba(16,185,129,0.18); color:#34d399;">Active</span>';
        return `
            <div class="item-row">
                <div class="item-row-header" style="align-items: center;">
                    <div>
                        <div style="color: #fff; font-weight: 600;">${escapeHtml(m.name || 'Member')} ${statusBadge}</div>
                        <div style="color: #38bdf8; font-size: 0.88rem; word-break: break-all;">${escapeHtml(m.email)}</div>
                        ${dateStr ? `<div style="color: #94a3b8; font-size: 0.78rem; margin-top: 2px;">Joined ${escapeHtml(dateStr)}</div>` : ''}
                    </div>
                    <div class="item-actions">
                        <button type="button" id="resend-btn-${Number(m.id)}" onclick="handleResendMemberEmail(${Number(m.id)})" class="btn btn-outline btn-sm" style="white-space: nowrap;">
                            <i class="fa-solid fa-envelope"></i> Resend Welcome Email
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

async function handleResendMemberEmail(memberId) {
    const btn = document.getElementById(`resend-btn-${memberId}`);
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending...';
    }
    try {
        const res = await fetch(getApiUrl(`/api/admin/members/${memberId}/resend-welcome`), {
            method: 'POST',
            headers: getAdminHeaders(),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to resend welcome email.');
        showToast(data.message || 'Welcome email sent!');
        await loadAdminMembers();
    } catch (err) {
        showToast(err.message || 'Failed to resend welcome email.', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = orig;
        }
    }
}

async function handleAddMember(e) {
    e.preventDefault();
    const name = document.getElementById('new-member-name').value.trim();
    const email = document.getElementById('new-member-email').value.trim();
    const btn = document.getElementById('add-member-btn');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Adding...';
    try {
        const res = await fetch(getApiUrl('/api/admin/members'), {
            method: 'POST',
            headers: getAdminHeaders(),
            body: JSON.stringify({ name, email }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to add member.');
        if (Array.isArray(data.members)) {
            adminMembersCache = data.members;
            renderMembersList();
        } else {
            await loadAdminMembers();
        }
        document.getElementById('add-member-form').reset();
        showToast(data.message || 'Member added!', data.emailSent ? 'success' : 'warning');
    } catch (err) {
        showToast(err.message || 'Failed to add member.', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
    }
}

async function handleSyncStripeBuyers() {
    const btn = document.getElementById('sync-stripe-btn');
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Syncing...';
    }
    try {
        const res = await fetch(getApiUrl('/api/admin/sync-stripe-buyers'), {
            method: 'POST',
            headers: getAdminHeaders(),
            body: JSON.stringify({ sendEmails: true }),
            cache: 'no-store'
        });
        const data = await parseApiResponse(res, 'Failed to sync buyers from Stripe.');
        if (Array.isArray(data.members)) {
            adminMembersCache = data.members;
            renderMembersList();
        } else {
            await loadAdminMembers();
        }
        showToast(data.message || 'Stripe sync complete!');
    } catch (err) {
        showToast(err.message || 'Failed to sync buyers from Stripe.', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = orig;
        }
    }
}
