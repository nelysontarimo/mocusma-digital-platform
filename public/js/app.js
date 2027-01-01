// =========================================================================
// STRICT FRESH-LOGIN GUARD & AUTOMATIC CACHE PURGE ON OPEN
// =========================================================================
(function enforceFreshLoginOnOpen() {
    // 1. Purge all browser CacheStorage entries immediately
    if ('caches' in window) {
        caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => {});
    }

    // 2. Keep valid authenticated session across tabs & refreshes; clear only stale transient caches
    if (!sessionStorage.getItem('mocusma_active_session')) {
        sessionStorage.setItem('mocusma_active_session', '1');
    }

    // 3. Also wipe session & API caches when the user closes or leaves the page
    window.addEventListener('pagehide', () => {
        Object.keys(localStorage).forEach(k => {
            if (k.startsWith('mocusma_instant_')) localStorage.removeItem(k);
        });
    });
})();
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(regs => {
        regs.forEach(r => r.unregister());
    });
}

// =========================================================================
// GLOBAL INSTANT LOADER (0ms Stale-While-Revalidate + Background Prefetch)
// =========================================================================
(function initGlobalInstantLoader() {
    const originalFetch = window.fetch.bind(window);
    const CACHE_PREFIX = 'mocusma_instant_';

    function getCacheKey(url, token) {
        const userTag = token ? token.slice(-10) : 'public';
        return `${CACHE_PREFIX}${userTag}_${url}`;
    }

    // Intercept all GET /api/* calls to return cached data immediately while updating in background
    window.fetch = async function(resource, options = {}) {
        const url = typeof resource === 'string' ? resource : resource.url;
        const method = (options.method || 'GET').toUpperCase();

        // If user mutates data (POST, PUT, DELETE), clear API cache so fresh data loads immediately
        if (url.startsWith('/api/') && method !== 'GET') {
            Object.keys(localStorage).forEach(k => {
                if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
            });
            return originalFetch(resource, options);
        }

        // Instant Stale-While-Revalidate for all GET /api/* requests
        if (url.startsWith('/api/') && method === 'GET') {
            const token = localStorage.getItem('mocusma_token');
            const key = getCacheKey(url, token);
            const cachedRaw = localStorage.getItem(key);

            const networkPromise = originalFetch(resource, options).then(async (res) => {
                if (res.ok) {
                    const clone = res.clone();
                    try {
                        const textData = await clone.text();
                        localStorage.setItem(key, textData);
                    } catch (e) {}
                }
                return res;
            });

            if (cachedRaw) {
                // Return cached response in 0ms while networkPromise updates cache silently
                networkPromise.catch(() => {});
                return new Response(cachedRaw, {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }

            return networkPromise;
        }

        return originalFetch(resource, options);
    };

    // Prefetch all relevant endpoints silently upon page load or login
    async function prefetchSystemData() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role') || '';
        const headers = token ? { 'Authorization': 'Bearer ' + token } : {};

        // 1. Public & Member Core Modules (Every visitor & member gets instant access)
        const publicUrls = ['/api/announcements', '/api/academics', '/api/events'];
        publicUrls.forEach(u => originalFetch(u, { headers }).then(async r => {
            if (r.ok) localStorage.setItem(getCacheKey(u, token), await r.text());
        }).catch(() => {}));

        if (!token) return;

        // 2. Logged-in Member Profile & Welfare
        const memberUrls = ['/api/me', '/api/welfare/my-requests'];
        memberUrls.forEach(u => originalFetch(u, { headers }).then(async r => {
            if (r.ok) localStorage.setItem(getCacheKey(u, token), await r.text());
        }).catch(() => {}));

        // 3. Role-Specific Executive & Admin Prefetch
        const roleUrls = [];
        if (['Treasurer', 'President', 'Audit Committee'].includes(role)) roleUrls.push('/api/finance');
        if (['Super Admin', 'President', 'General Secretary'].includes(role)) roleUrls.push('/api/admin/users');
        if (['President', 'Minister', 'General Secretary'].includes(role)) roleUrls.push('/api/admin/welfare');
        if (['Super Admin', 'President', 'Audit Committee'].includes(role)) roleUrls.push('/api/admin/audit-logs');
        if (role === 'Super Admin') {
            roleUrls.push('/api/admin/permissions', '/api/admin/security', '/api/admin/updates', '/api/admin/support', '/api/admin/handover', '/api/admin/stats');
        }

        roleUrls.forEach(u => originalFetch(u, { headers }).then(async r => {
            if (r.ok) localStorage.setItem(getCacheKey(u, token), await r.text());
        }).catch(() => {}));
    }

    // Run prefetch immediately and after login
    setTimeout(prefetchSystemData, 150);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(prefetchSystemData, 600));
})();
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
}

document.addEventListener('DOMContentLoaded', () => {
    const savedTheme = localStorage.getItem('mocusma_theme') || 'dark';
    document.documentElement.setAttribute('data-theme', savedTheme);
    const themeBtn = document.getElementById('btnThemeToggle');
    if (themeBtn) themeBtn.innerText = savedTheme === 'dark' ? '☀️ Light' : '🌙 Dark';

    let cachedUsers = [];
    let cachedAuditLogs = [];
    let cachedFinanceRecords = [];
    let cachedAttendees = [];
    let currentEventTitle = '';

    function downloadCSV(filename, headers, rows) {
        const escapeCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
        const csvContent = [headers.map(escapeCell).join(','), ...rows.map(r => r.map(escapeCell).join(','))].join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    function openModal(id) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'flex';
    }

    function closeModal(id) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    }

    function renderRoleDashboard(role) {
        const leaderSection = document.getElementById('leaderDashboardSection');
        const grid = document.getElementById('leaderDashGrid');
        const titleEl = document.getElementById('leaderDashTitle');
        const subEl = document.getElementById('leaderDashSub');
        if (!leaderSection || !grid) return;

        const roleConfigs = {
            'President': {
                title: '👑 PRESIDENT EXECUTIVE DASHBOARD',
                sub: 'Executive Oversight, Welfare Approvals & Financial Accountability',
                cards: [
                    { icon: '🤝', name: 'Approve Welfare', desc: 'Review & approve student support', action: 'open-admin-tool', target: 'adminContentModal' },
                    { icon: '💳', name: 'Treasury Overview', desc: 'Inspect net balance & ledger', action: 'trigger-card', target: 'cardFinance' },
                    { icon: '📢', name: 'Executive Notices', desc: 'Publish official club notices', action: 'open-admin-tool', target: 'adminContentModal' },
                    { icon: '📜', name: 'Activity Audit Logs', desc: 'Monitor leadership actions', action: 'open-admin-tool', target: 'adminAuditModal' }
                ]
            },
            'General Secretary': {
                title: '📝 GENERAL SECRETARY SECRETARIAT',
                sub: 'Official Communications, Event Attendance & Member Records',
                cards: [
                    { icon: '📢', name: 'Publish Notices', desc: 'Post & manage announcements', action: 'open-admin-tool', target: 'adminContentModal' },
                    { icon: '📅', name: 'Events & Attendance', desc: 'Schedule events & export RSVPs', action: 'trigger-card', target: 'cardEvents' },
                    { icon: '👥', name: 'Member Directory', desc: 'View registered club members', action: 'open-admin-tool', target: 'adminUsersModal' }
                ]
            },
            'Treasurer': {
                title: '💰 TREASURER TREASURY DESK',
                sub: 'Income & Expense Recording, Net Balance & Audit Exports',
                cards: [
                    { icon: '➕', name: 'Record Transaction', desc: 'Log new Income or Expense', action: 'open-admin-tool', target: 'adminContentModal' },
                    { icon: '💳', name: 'Balance & Ledger', desc: 'View net balance & export CSV', action: 'trigger-card', target: 'cardFinance' }
                ]
            },
            'Minister': {
                title: '🎓 MINISTERIAL OPERATIONS DESK',
                sub: 'Student Welfare Support, Academic Resources & Club Activities',
                cards: [
                    { icon: '🤝', name: 'Welfare Support', desc: 'Process & approve welfare requests', action: 'open-admin-tool', target: 'adminContentModal' },
                    { icon: '📖', name: 'Academic Uploads', desc: 'Share past papers & study notes', action: 'open-admin-tool', target: 'adminContentModal' },
                    { icon: '📅', name: 'Event Coordination', desc: 'Manage events & check attendance', action: 'trigger-card', target: 'cardEvents' }
                ]
            },
            'Audit Committee': {
                title: '🔍 AUDIT & COMPLIANCE DESK',
                sub: 'Independent Financial Verification & System Activity Logs',
                cards: [
                    { icon: '💳', name: 'Audit Ledger', desc: 'Verify transactions & export CSV', action: 'trigger-card', target: 'cardFinance' },
                    { icon: '📜', name: 'Security Audit Trail', desc: 'Inspect all recorded actions', action: 'open-admin-tool', target: 'adminAuditModal' }
                ]
            }
        };

        const cfg = roleConfigs[role];
        if (!cfg) {
            leaderSection.style.display = 'none';
            return;
        }

        titleEl.innerText = cfg.title;
        subEl.innerText = cfg.sub;
        grid.innerHTML = cfg.cards.map(c => `
            <div class="card role-dash-card" data-action="${c.action}" data-target="${c.target}">
                <div class="card-icon">${c.icon}</div>
                <h3>${c.name}</h3>
                <p>${c.desc}</p>
            </div>
        `).join('');
        leaderSection.style.display = 'block';
    }

    function updateUI() {
        const token = localStorage.getItem('mocusma_token');
        const name = localStorage.getItem('mocusma_name');
        const role = localStorage.getItem('mocusma_role');
        const memNo = localStorage.getItem('mocusma_mem');
        const authDiv = document.getElementById('authButtons');
        const sysAdminSection = document.getElementById('sysAdminSection');
        const cardMembersTitle = document.getElementById('cardMembersTitle');
        const cardMembersSub = document.getElementById('cardMembersSub');

        if (token && name) {
            { const _el = document.getElementById('userStatus'); if (_el) _el.innerText = `${name} (${role} | ${memNo})`; }
            if (authDiv) authDiv.innerHTML = '<button id="btnOpenProfile" class="btn">My Profile</button><button id="btnLogout" class="btn-outline">Logout</button>';
            if (sysAdminSection) sysAdminSection.style.display = (role === 'Super Admin') ? 'block' : 'none';
            renderRoleDashboard(role);
            if (cardMembersTitle) cardMembersTitle.innerText = 'My Profile';
            if (cardMembersSub) cardMembersSub.innerText = 'Digital ID & Welfare Tracker';
        } else {
            const currentTheme = localStorage.getItem('mocusma_theme') || 'dark';
            localStorage.clear();
            localStorage.setItem('mocusma_theme', currentTheme);
            { const _el = document.getElementById('userStatus'); if (_el) _el.innerText = 'Public Visitor'; }
            if (authDiv) authDiv.innerHTML = '<button id="btnOpenLogin" class="btn">Login</button><button id="btnOpenRegister" class="btn-outline">Register (Member)</button>';
            if (sysAdminSection) sysAdminSection.style.display = 'none';
            const leaderSec = document.getElementById('leaderDashboardSection');
            if (leaderSec) leaderSec.style.display = 'none';
            if (cardMembersTitle) cardMembersTitle.innerText = 'Members';
            if (cardMembersSub) cardMembersSub.innerText = 'Registration & Membership';
        }
    }

    function renderUsersList(filterText = '') {
        const usersDiv = document.getElementById('adminUsersList');
        const isSuperAdmin = localStorage.getItem('mocusma_role') === 'Super Admin';
        const q = filterText.toLowerCase().trim();
        const filtered = cachedUsers.filter(u =>
            (u.full_name || '').toLowerCase().includes(q) ||
            (u.membership_number || '').toLowerCase().includes(q) ||
            (u.email || '').toLowerCase().includes(q) ||
            (u.role || '').toLowerCase().includes(q) ||
            (u.status || '').toLowerCase().includes(q)
        );
        if (!filtered.length) {
            usersDiv.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem;">No matching accounts found.</p>';
            return;
        }
        usersDiv.innerHTML = filtered.map(u => `
            <div class="user-row">
                <strong>${u.full_name}</strong> (${u.membership_number})<br>
                <small style="color:var(--text-muted);">${u.email} • ${u.program} • Role: <strong>${u.role}</strong> • Status: <strong style="color:${u.status === 'Active' ? '#10b981' : '#ef4444'};">${u.status}</strong></small>
                ${isSuperAdmin ? `
                <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
                    <select class="role-select" data-id="${u.id}" style="min-height:36px; padding:4px 8px; border-radius:6px; background:var(--input-bg); color:var(--text-main); border:1px solid var(--border-color);">
                        <option value="Member" ${u.role === 'Member' ? 'selected' : ''}>Member</option>
                        <option value="Minister" ${u.role === 'Minister' ? 'selected' : ''}>Minister</option>
                        <option value="General Secretary" ${u.role === 'General Secretary' ? 'selected' : ''}>General Secretary</option>
                        <option value="Treasurer" ${u.role === 'Treasurer' ? 'selected' : ''}>Treasurer</option>
                        <option value="President" ${u.role === 'President' ? 'selected' : ''}>President</option>
                        <option value="Audit Committee" ${u.role === 'Audit Committee' ? 'selected' : ''}>Audit Committee</option>
                        <option value="Super Admin" ${u.role === 'Super Admin' ? 'selected' : ''}>Super Admin</option>
                    </select>
                    <select class="status-select" data-id="${u.id}" style="min-height:36px; padding:4px 8px; border-radius:6px; background:var(--input-bg); color:var(--text-main); border:1px solid var(--border-color);">
                        <option value="Active" ${u.status === 'Active' ? 'selected' : ''}>Active</option>
                        <option value="Suspended" ${u.status === 'Suspended' ? 'selected' : ''}>Suspended</option>
                    </select>
                    <button class="btn save-role-btn" data-id="${u.id}" style="min-height:36px; padding:4px 12px;">Save</button>
                    <button class="btn-outline del-user-btn" data-id="${u.id}" style="min-height:36px; padding:4px 10px; color:#ef4444; border-color:#ef4444;">Delete</button>
                </div>` : ''}
            </div>
        `).join('');
    }

    function renderAuditList(filterText = '') {
        const auditDiv = document.getElementById('adminAuditList');
        const q = filterText.toLowerCase().trim();
        const filtered = cachedAuditLogs.filter(log =>
            (log.actor_name || '').toLowerCase().includes(q) ||
            (log.action || '').toLowerCase().includes(q)
        );
        auditDiv.innerHTML = filtered.length ? filtered.map(log => `
            <div class="user-row" style="font-size:0.82rem;">
                <strong style="color:var(--emerald);">${log.actor_name}</strong>: ${log.action}<br>
                <small style="color:var(--text-muted);">${new Date(log.created_at).toLocaleString()}</small>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No matching audit logs.</p>';
    }

    function renderFinanceLedger(searchText = '', typeFilter = 'All') {
        const listEl = document.getElementById('financeLedgerItems');
        if (!listEl) return;
        const q = searchText.toLowerCase().trim();
        const filtered = cachedFinanceRecords.filter(f => {
            const matchesType = typeFilter === 'All' || f.type === typeFilter;
            const matchesText = (f.description || '').toLowerCase().includes(q) || (f.transaction_code || '').toLowerCase().includes(q);
            return matchesType && matchesText;
        });
        listEl.innerHTML = filtered.length ? filtered.map(f => 
            `<div class="user-row"><strong style="color:${f.type === 'Income' ? '#10b981' : '#f59e0b'};">${f.type}: TZS ${Number(f.amount).toLocaleString()}</strong><p style="margin-top:4px; color:var(--text-muted);">${f.description} (${f.transaction_code})</p></div>`
        ).join('') : '<p style="color:var(--text-muted);">No matching transactions found.</p>';
    }

    async function loadEventsModal() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const isLeader = ['Super Admin', 'President', 'General Secretary', 'Minister'].includes(role);
        const headers = token ? { 'Authorization': 'Bearer ' + token } : {};

        { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Club Activities & Events'; }
        const content = document.getElementById('infoModalContent');
        content.innerHTML = 'Loading events...';
        openModal('infoModal');

        const res = await fetch('/api/events', { headers });
        const data = await res.json();
        content.innerHTML = data.length ? data.map(ev => {
            const rsvped = Boolean(ev.user_rsvped);
            return `
                <div class="user-row">
                    <strong style="color:var(--emerald);">${ev.title}</strong><br>
                    <small style="color:var(--text-muted);">📅 ${ev.event_date} | 📍 ${ev.location} | 👥 <strong>${ev.rsvp_count || 0} Attending</strong></small>
                    <p style="margin-top:6px; font-size:0.9rem;">${ev.description}</p>
                    <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:10px;">
                        <button class="${rsvped ? 'btn-outline' : 'btn'} rsvp-event-btn" data-id="${ev.id}" style="min-height:36px; padding:6px 12px; font-size:0.82rem; ${rsvped ? 'border-color:#10b981; color:#10b981;' : ''}">
                            ${rsvped ? '✅ Attending (Cancel)' : '✋ RSVP / Attend'}
                        </button>
                        ${isLeader ? `<button class="btn-outline view-attendees-btn" data-id="${ev.id}" data-title="${ev.title}" style="min-height:36px; padding:6px 12px; font-size:0.82rem;">📋 View Attendees (${ev.rsvp_count || 0})</button>` : ''}
                    </div>
                </div>
            `;
        }).join('') : '<p style="color:var(--text-muted);">No events scheduled yet.</p>';
    }

    async function loadAdminToolData(modalId) {
        const token = localStorage.getItem('mocusma_token');
        const headers = { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' };

        if (modalId === 'adminUsersModal') {
            const res = await fetch('/api/admin/users', { headers });
            cachedUsers = await res.json();
            renderUsersList();
        } else if (modalId === 'adminRolesModal') {
            const res = await fetch('/api/admin/permissions', { headers });
            const perms = await res.json();
            document.getElementById('adminPermissionsList').innerHTML = perms.map(p => `
                <div class="user-row">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                        <strong style="color:var(--emerald);">${p.role_name}</strong>
                        <span style="font-size:0.75rem; padding:2px 8px; border-radius:99px; font-weight:700; background:${(p.review_status || '').includes('Review Required') ? '#f59e0b' : '#10b981'}; color:#000;">${p.review_status || 'Verified'}</span>
                    </div>
                    <textarea class="perm-input" data-role="${p.role_name}" rows="2" style="margin-top:6px;">${p.permissions}</textarea>
                    <button class="btn save-perm-btn" data-role="${p.role_name}" style="min-height:36px; padding:4px 12px; margin-top:6px;">Verify & Save Permissions</button>
                </div>
            `).join('');
        } else if (modalId === 'adminSecurityModal') {
            const res = await fetch('/api/admin/security', { headers });
            const settings = await res.json();
            const map = {};
            settings.forEach(s => map[s.setting_key] = s.setting_value);
            { const _el = document.getElementById('secMinPass'); if (_el) _el.value = map.min_password_length || '8'; }
            { const _el = document.getElementById('secAllowReg'); if (_el) _el.value = map.allow_public_registration || 'true'; }
            { const _el = document.getElementById('secMaintMode'); if (_el) _el.value = map.maintenance_mode || 'false'; }
        } else if (modalId === 'adminAuditModal') {
            const res = await fetch('/api/admin/audit-logs', { headers });
            cachedAuditLogs = await res.json();
            renderAuditList();
        } else if (modalId === 'adminUpdatesModal') {
            const res = await fetch('/api/admin/updates');
            const updates = await res.json();
            document.getElementById('systemUpdatesList').innerHTML = updates.length ? updates.map(u => `
                <div class="user-row">
                    <strong style="color:var(--emerald);">${u.version} — ${u.title}</strong>
                    <p style="font-size:0.85rem; margin-top:4px;">${u.notes}</p>
                    <small style="color:var(--text-muted);">Deployed by ${u.deployed_by} • ${new Date(u.created_at).toLocaleDateString()}</small>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No system updates logged yet.</p>';
        } else if (modalId === 'adminSupportModal') {
            const res = await fetch('/api/admin/support', { headers });
            const tickets = await res.json();
            document.getElementById('adminSupportList').innerHTML = tickets.length ? tickets.map(t => `
                <div class="user-row">
                    <strong>${t.ticket_code}: ${t.subject}</strong> (${t.status})<br>
                    <small style="color:var(--text-muted);">From: ${t.full_name || 'Member'} | ${t.description}</small>
                    <div style="display:flex; gap:6px; margin-top:8px;">
                        <input type="text" class="sup-reply-input" data-id="${t.id}" placeholder="Resolution note..." value="${t.admin_response || ''}" style="flex:1; min-height:36px; padding:4px 8px; border-radius:6px; background:var(--input-bg); color:var(--text-main); border:1px solid var(--border-color);">
                        <button class="btn resolve-ticket-btn" data-id="${t.id}" style="min-height:36px; padding:4px 12px;">Resolve</button>
                    </div>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No technical support tickets submitted yet.</p>';
        } else if (modalId === 'adminContentModal') {
            const [nRes, aRes, eRes, wRes] = await Promise.all([
                fetch('/api/announcements'),
                fetch('/api/academics'),
                fetch('/api/events'),
                fetch('/api/admin/welfare', { headers })
            ]);
            const [nData, aData, eData, wData] = await Promise.all([nRes.json(), aRes.json(), eRes.json(), wRes.json()]);

            document.getElementById('adminManageNotices').innerHTML = nData.map(n => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0; font-size:0.82rem;">
                    <span>${n.title}</span>
                    <button class="btn-outline del-item-btn" data-type="announcements" data-id="${n.id}" style="min-height:28px; padding:2px 8px; color:#ef4444; border-color:#ef4444;">Del</button>
                </div>
            `).join('');

            document.getElementById('adminManageAcademics').innerHTML = aData.map(a => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0; font-size:0.82rem;">
                    <span>[${a.course_code}] ${a.title}</span>
                    <button class="btn-outline del-item-btn" data-type="academics" data-id="${a.id}" style="min-height:28px; padding:2px 8px; color:#ef4444; border-color:#ef4444;">Del</button>
                </div>
            `).join('');

            document.getElementById('adminManageEvents').innerHTML = eData.map(ev => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0; font-size:0.82rem;">
                    <span>${ev.title} (${ev.rsvp_count || 0} RSVPs)</span>
                    <button class="btn-outline del-item-btn" data-type="events" data-id="${ev.id}" style="min-height:28px; padding:2px 8px; color:#ef4444; border-color:#ef4444;">Del</button>
                </div>
            `).join('');

            document.getElementById('adminWelfareList').innerHTML = Array.isArray(wData) && wData.length ? wData.map(w => `
                <div class="user-row">
                    <strong>${w.tracking_code}</strong> — ${w.category} (${w.status})<br>
                    <small style="color:var(--text-muted);">${w.full_name || 'Member'}: ${w.description}</small><br>
                    <button class="btn-outline approve-welfare-btn" data-id="${w.id}" style="margin-top:6px;">Approve</button>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No welfare requests.</p>';
        }
    }

    async function loadMemberProfile() {
        const token = localStorage.getItem('mocusma_token');
        if (!token) return;
        const headers = { 'Authorization': 'Bearer ' + token };
        openModal('profileModal');
        const [meRes, wRes] = await Promise.all([fetch('/api/me', { headers }), fetch('/api/welfare/my-requests', { headers })]);
        const [me, myWelfare] = await Promise.all([meRes.json(), wRes.json()]);

        if (meRes.ok) {
            document.getElementById('digitalIdCard').innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                    <span style="font-size:0.75rem; letter-spacing:1px; color:#10b981; font-weight:700;">MoCUSMA DIGITAL ID</span>
                    <span style="background:#10b981; color:#000; padding:2px 8px; border-radius:99px; font-size:0.75rem; font-weight:700;">${me.status}</span>
                </div>
                <h3 style="font-size:1.25rem; margin-bottom:4px;">${me.full_name}</h3>
                <p style="font-size:0.9rem; color:#d1fae5; margin-bottom:8px;">ID: <strong>${me.membership_number}</strong> • Role: <strong>${me.role}</strong></p>
                <p style="font-size:0.8rem; color:#a3a3a3;">Program: ${me.program} ${me.year_of_study > 0 ? '(Year ' + me.year_of_study + ')' : ''}</p>
            `;
        }
        if (wRes.ok) {
            document.getElementById('myWelfareList').innerHTML = myWelfare.length ? myWelfare.map(w => `
                <div class="user-row">
                    <strong>${w.tracking_code} — ${w.category}</strong> (${w.status})
                    <p style="font-size:0.85rem; color:var(--text-muted); margin-top:4px;">${w.description}</p>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No welfare requests submitted yet.</p>';
        }
    }

    document.addEventListener('input', (e) => {
        if (e.target.id === 'searchUsersInput') renderUsersList(e.target.value);
        else if (e.target.id === 'searchAuditInput') renderAuditList(e.target.value);
        else if (e.target.id === 'searchFinanceInput') renderFinanceLedger(e.target.value, document.getElementById('filterFinanceType')?.value || 'All');
    });

    document.addEventListener('change', (e) => {
        if (e.target.id === 'filterFinanceType') renderFinanceLedger(document.getElementById('searchFinanceInput')?.value || '', e.target.value);
    });

    document.addEventListener('click', async (e) => {
        const target = e.target;
        const token = localStorage.getItem('mocusma_token');

        if (target.id === 'btnThemeToggle') {
            const next = (document.documentElement.getAttribute('data-theme') || 'dark') === 'dark' ? 'light' : 'dark';
            document.documentElement.setAttribute('data-theme', next);
            localStorage.setItem('mocusma_theme', next);
            target.innerText = next === 'dark' ? '☀️ Light' : '🌙 Dark';
            return;
        }

        if (target.classList.contains('close-btn')) { closeModal(target.getAttribute('data-close')); return; }
        if (target.classList.contains('modal-overlay')) { target.style.display = 'none'; return; }

        if (target.id === 'btnOpenLogin') openModal('loginModal');
        else if (target.id === 'btnOpenRegister') openModal('registerModal');
        else if (target.id === 'btnOpenProfile') loadMemberProfile();
        else if (target.id === 'btnNewWelfareFromProfile') { closeModal('profileModal'); openModal('welfareModal'); }
        else if (target.id === 'btnLogout') {
            const t = localStorage.getItem('mocusma_theme') || 'dark';
            localStorage.clear();
            localStorage.setItem('mocusma_theme', t);
            updateUI();
        }
        else if (target.id === 'btnSwitchToOwner') { closeModal('loginModal'); openModal('ownerRegisterModal'); }

        if (target.classList.contains('rsvp-event-btn')) {
            if (!token) { alert('Please log in to RSVP for club events.'); openModal('loginModal'); return; }
            const eventId = target.getAttribute('data-id');
            const res = await fetch(`/api/events/${eventId}/rsvp`, {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (res.ok) loadEventsModal();
            return;
        }

        if (target.classList.contains('view-attendees-btn')) {
            const eventId = target.getAttribute('data-id');
            currentEventTitle = target.getAttribute('data-title');
            { const _el = document.getElementById('attendeesModalTitle'); if (_el) _el.innerText = `Attendees: ${currentEventTitle}`; }
            openModal('eventAttendeesModal');
            const res = await fetch(`/api/events/${eventId}/attendees`, { headers: { 'Authorization': 'Bearer ' + token } });
            cachedAttendees = await res.json();
            { const _el = document.getElementById('attendeesCountBadge'); if (_el) _el.innerText = `${cachedAttendees.length} confirmed attendees`; }
            document.getElementById('eventAttendeesList').innerHTML = cachedAttendees.length ? cachedAttendees.map((a, idx) => `
                <div class="user-row" style="font-size:0.88rem;">
                    <strong>${idx + 1}. ${a.full_name}</strong> (${a.membership_number})<br>
                    <small style="color:var(--text-muted);">${a.program} • ${a.email}</small>
                </div>
            `).join('') : '<p style="color:var(--text-muted);">No members have RSVPed yet.</p>';
            return;
        }

        if (target.id === 'btnExportAttendeesCsv') {
            downloadCSV(`attendance-${currentEventTitle.replace(/\s+/g, '-')}.csv`, ['Membership ID', 'Full Name', 'Program', 'Email', 'RSVP Time'], cachedAttendees.map(a => [a.membership_number, a.full_name, a.program, a.email, new Date(a.rsvp_time).toLocaleString()]));
            return;
        }
        if (target.id === 'btnExportUsersCsv') {
            downloadCSV('mocusma-users.csv', ['ID', 'Name', 'Email', 'Program', 'Role', 'Status'], cachedUsers.map(u => [u.membership_number, u.full_name, u.email, u.program, u.role, u.status]));
            return;
        }
        if (target.id === 'btnExportFinanceCsv') {
            downloadCSV('mocusma-finance.csv', ['Code', 'Type', 'Amount', 'Description', 'Status'], cachedFinanceRecords.map(f => [f.transaction_code, f.type, f.amount, f.description, f.status]));
            return;
        }
        if (target.id === 'btnDownloadFullBackup') {
            const msg = document.getElementById('backupStatusMsg');
            msg.innerText = 'Generating full PostgreSQL backup...';
            const res = await fetch('/api/admin/backup', { headers: { 'Authorization': 'Bearer ' + token } });
            const backupData = await res.json();
            if (res.ok) {
                const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `mocusma-backup-${new Date().toISOString().slice(0,10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
                msg.innerText = 'Full database backup downloaded successfully!';
            } else {
                msg.style.color = '#ef4444';
                msg.innerText = 'Backup failed: ' + backupData.error;
            }
            return;
        }

        if (target.classList.contains('save-role-btn')) {
            const uid = target.getAttribute('data-id');
            const role = document.querySelector(`.role-select[data-id="${uid}"]`).value;
            const status = document.querySelector(`.status-select[data-id="${uid}"]`).value;
            const res = await fetch(`/api/admin/users/${uid}/role`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ role, status })
            });
            if (res.ok) { alert('Account updated!'); loadAdminToolData('adminUsersModal'); }
            return;
        }

        if (target.classList.contains('del-user-btn')) {
            if (!confirm('Delete this user permanently?')) return;
            const uid = target.getAttribute('data-id');
            const res = await fetch(`/api/admin/users/${uid}`, {
                method: 'DELETE',
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (res.ok) loadAdminToolData('adminUsersModal');
            else alert((await res.json()).error);
            return;
        }

        if (target.classList.contains('save-perm-btn')) {
            const rName = target.getAttribute('data-role');
            const perms = document.querySelector(`.perm-input[data-role="${rName}"]`).value;
            const res = await fetch(`/api/admin/permissions/${encodeURIComponent(rName)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ permissions: perms })
            });
            if (res.ok) alert(`Permissions updated for ${rName}!`);
            return;
        }

        if (target.classList.contains('resolve-ticket-btn')) {
            const tid = target.getAttribute('data-id');
            const reply = document.querySelector(`.sup-reply-input[data-id="${tid}"]`).value;
            const res = await fetch(`/api/admin/support/${tid}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ status: 'Resolved', admin_response: reply })
            });
            if (res.ok) { alert('Support ticket resolved!'); loadAdminToolData('adminSupportModal'); }
            return;
        }

        if (target.classList.contains('del-item-btn')) {
            if (!confirm('Delete this item?')) return;
            const res = await fetch(`/api/${target.getAttribute('data-type')}/${target.getAttribute('data-id')}`, {
                method: 'DELETE',
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (res.ok) loadAdminToolData('adminContentModal');
            return;
        }

        if (target.classList.contains('approve-welfare-btn')) {
            const res = await fetch(`/api/admin/welfare/${target.getAttribute('data-id')}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ status: 'Approved' })
            });
            if (res.ok) { alert('Welfare approved!'); loadAdminToolData('adminContentModal'); }
            return;
        }

        const roleCard = target.closest('.role-dash-card');
        if (roleCard) {
            const action = roleCard.getAttribute('data-action');
            const dest = roleCard.getAttribute('data-target');
            if (action === 'open-admin-tool') {
                openModal(dest);
                loadAdminToolData(dest);
            } else if (action === 'trigger-card') {
                const targetCard = document.getElementById(dest);
                if (targetCard) targetCard.click();
            }
            return;
        }

        const adminCard = target.closest('.admin-subcard');
        if (adminCard) {
            const modalId = adminCard.getAttribute('data-admin-tool');
            openModal(modalId);
            loadAdminToolData(modalId);
            return;
        }

        const card = target.closest('.card');
        if (!card) return;

        if (card.id === 'cardMembers') {
            if (token) loadMemberProfile();
            else openModal('registerModal');
        } else if (card.id === 'cardWelfare') {
            if (!token) { alert('Please log in first.'); openModal('loginModal'); return; }
            openModal('welfareModal');
        } else if (card.id === 'cardReportIssue') {
            if (!token) { alert('Please log in first to report an issue.'); openModal('loginModal'); return; }
            openModal('userSupportModal');
        } else if (card.id === 'cardNotices') {
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Official Announcements'; }
            openModal('infoModal');
            const data = await (await fetch('/api/announcements')).json();
            { const _el = document.getElementById('infoModalContent'); if (_el) _el.innerHTML = data.length ? data.map(n => `<div class="user-row"><strong style="color:var(--emerald); }">${n.title}</strong><p style="margin-top:4px; color:var(--text-muted);">${n.content}</p></div>`).join('') : '<p style="color:var(--text-muted);">No announcements yet.</p>';
        } else if (card.id === 'cardAcademics') {
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Academics & Learning Resources'; }
            openModal('infoModal');
            const data = await (await fetch('/api/academics')).json();
            { const _el = document.getElementById('infoModalContent'); if (_el) _el.innerHTML = data.length ? data.map(a => `<div class="user-row"><strong style="color:var(--emerald); }">[${a.course_code}] ${a.title}</strong><br><a href="${a.resource_url}" target="_blank" style="color:var(--emerald); text-decoration:underline;">Open Resource ↗</a></div>`).join('') : '<p style="color:var(--text-muted);">No resources uploaded yet.</p>';
        } else if (card.id === 'cardEvents') {
            loadEventsModal();
        } else if (card.id === 'cardFinance') {
            if (!token) { alert('Log in with authorized credentials.'); openModal('loginModal'); return; }
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Financial Balance & Ledger'; }
            openModal('infoModal');
            const res = await fetch('/api/finance', { headers: { 'Authorization': 'Bearer ' + token } });
            const data = await res.json();
            if (!res.ok) { { const _el = document.getElementById('infoModalContent'); if (_el) _el.innerHTML = `<p style="color:#ef4444; }">${data.error}</p>`; return; }
            cachedFinanceRecords = data.records;
            document.getElementById('infoModalContent').innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px; margin-bottom:14px;">
                    <div style="background:var(--bg-main); border:1px solid var(--border-color); border-radius:10px; padding:10px;">
                        <small style="color:var(--text-muted); font-size:0.72rem;">INCOME</small>
                        <div style="color:#10b981; font-weight:700; font-size:0.9rem;">TZS ${Number(data.summary.totalIncome).toLocaleString()}</div>
                    </div>
                    <div style="background:var(--bg-main); border:1px solid var(--border-color); border-radius:10px; padding:10px;">
                        <small style="color:var(--text-muted); font-size:0.72rem;">EXPENSES</small>
                        <div style="color:#f59e0b; font-weight:700; font-size:0.9rem;">TZS ${Number(data.summary.totalExpense).toLocaleString()}</div>
                    </div>
                    <div style="background:var(--dark-green); border:1px solid #10b981; border-radius:10px; padding:10px; color:#fff;">
                        <small style="color:#d1fae5; font-size:0.72rem;">BALANCE</small>
                        <div style="font-weight:700; font-size:0.9rem;">TZS ${Number(data.summary.netBalance).toLocaleString()}</div>
                    </div>
                </div>
                <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:12px;">
                    <input type="text" id="searchFinanceInput" placeholder="Search code or description..." style="flex:1; min-width:160px; min-height:38px; padding:6px 10px; border-radius:8px; border:1px solid var(--border-color); background:var(--input-bg); color:var(--text-main);">
                    <select id="filterFinanceType" style="min-height:38px; padding:6px 10px; border-radius:8px; border:1px solid var(--border-color); background:var(--input-bg); color:var(--text-main);">
                        <option value="All">All</option>
                        <option value="Income">Income</option>
                        <option value="Expense">Expense</option>
                    </select>
                    <button type="button" id="btnExportFinanceCsv" class="btn-outline" style="min-height:38px; padding:6px 12px; font-size:0.8rem; border-color:#10b981; color:#10b981;">📥 CSV</button>
                </div>
                <div id="financeLedgerItems"></div>
            `;
            renderFinanceLedger();
        }
    });

    document.getElementById('securitySettingsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('secSaveMsg');
        const res = await fetch('/api/admin/security', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({
                min_password_length: document.getElementById('secMinPass').value,
                allow_public_registration: document.getElementById('secAllowReg').value,
                maintenance_mode: document.getElementById('secMaintMode').value
            })
        });
        const data = await res.json();
        msg.innerText = res.ok ? data.message : data.error;
    });

    document.getElementById('systemUpdateForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('updMsg');
        const ver = document.getElementById('updVersion').value;
        const res = await fetch('/api/admin/updates', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ version: ver, title: document.getElementById('updTitle').value, notes: document.getElementById('updNotes').value })
        });
        if (res.ok) {
            msg.innerText = 'System update deployed!';
            { const _el = document.getElementById('sysVersionBadge'); if (_el) _el.innerText = ver; }
            document.getElementById('systemUpdateForm')?.reset();
            loadAdminToolData('adminUpdatesModal');
        }
    });

    document.getElementById('userSupportForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('supMsg');
        const res = await fetch('/api/support', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ subject: document.getElementById('supSubject').value, description: document.getElementById('supDesc').value })
        });
        const data = await res.json();
        msg.innerText = res.ok ? `Ticket submitted! Tracking ID: ${data.ticket_code}` : data.error;
        if (res.ok) document.getElementById('userSupportForm')?.reset();
    });

    document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('passChangeMsg');
        const res = await fetch('/api/me/password', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ current_password: document.getElementById('currPassword').value, new_password: document.getElementById('newPassword').value })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? data.message : data.error;
        if (res.ok) document.getElementById('changePasswordForm')?.reset();
    });

    document.getElementById('ownerRegisterForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('ownerRegMsg');
        const res = await fetch('/api/register-owner', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ full_name: document.getElementById('ownerName').value, email: document.getElementById('ownerEmail').value,
                gender: document.getElementById('regGender')?.value || '',
                phone_number: document.getElementById('regPhone')?.value.trim() || '', password: document.getElementById('ownerPassword').value, auth_code: document.getElementById('ownerAuthCode').value })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? `Success! ID: ${data.user.membership_number}` : data.error;
        if (res.ok) document.getElementById('ownerRegisterForm')?.reset();
    });

    document.getElementById('registerForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('regMsg');
        const emailVal = document.getElementById('regEmail').value.trim();
        const passVal = document.getElementById('regPassword').value;
        const confirmPassVal = document.getElementById('regConfirmPassword')?.value || '';
        if (passVal !== confirmPassVal) {
            msg.style.color = '#ef4444';
            msg.innerText = 'Passwords do not match. Please re-enter and confirm your password.';
            return;
        }
        const res = await fetch('/api/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                first_name: document.getElementById('regFirstName')?.value.trim() || '',
                middle_name: document.getElementById('regMiddleName')?.value.trim() || '',
                last_name: document.getElementById('regLastName')?.value.trim() || '',
                full_name: [
                    document.getElementById('regFirstName')?.value.trim(),
                    document.getElementById('regMiddleName')?.value.trim(),
                    document.getElementById('regLastName')?.value.trim()
                ].filter(Boolean).join(' '),
                email: emailVal,
                gender: document.getElementById('regGender')?.value || '',
                phone_number: document.getElementById('regPhone')?.value.trim() || '',
                registration_number: document.getElementById('regRegNo')?.value.trim() || '',
                program: document.getElementById('regProgram').value.trim(),
                year_of_study: parseInt(document.getElementById('regYear').value, 10) || 1,
                password: document.getElementById('regPassword').value
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        if (res.ok) {
            const memNo = data.user?.membership_number || '';
            msg.innerText = 'Registered! ID: ' + memNo + '. Redirecting to Sign In...';
            document.getElementById('registerForm')?.reset();
            setTimeout(() => {
                const regModal = document.getElementById('registerModal');
                const loginModal = document.getElementById('loginModal');
                if (regModal) regModal.style.display = 'none';
                if (loginModal) loginModal.style.display = 'flex';
                const loginEmailInput = document.getElementById('loginEmail');
                if (loginEmailInput) loginEmailInput.value = emailVal;
                const loginMsg = document.getElementById('loginMsg');
                if (loginMsg) {
                    loginMsg.style.color = '#059669';
                    loginMsg.innerText = 'Registration successful (' + memNo + '). Please enter your password to sign in.';
                }
            }, 900);
        } else {
            msg.innerText = data.error || 'Registration failed.';
        }
    });

    document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('loginMsg');
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: document.getElementById('loginEmail').value, password: document.getElementById('loginPassword').value })
        });
        const data = await res.json();
        if (res.ok) {
            localStorage.setItem('mocusma_token', data.token);
            localStorage.setItem('mocusma_name', data.name);
            localStorage.setItem('mocusma_role', data.role);
            localStorage.setItem('mocusma_mem', data.membership_number);
            msg.innerText = '';
            closeModal('loginModal');
            updateUI();
        } else {
            msg.style.color = '#ef4444';
            msg.innerText = data.error;
        }
    });

    document.getElementById('welfareForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('welfareMsg');
        const res = await fetch('/api/welfare', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ category: document.getElementById('welfareCategory').value, description: document.getElementById('welfareDesc').value })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? `Submitted! Tracking Code: ${data.tracking_code}` : data.error;
        if (res.ok) document.getElementById('welfareForm')?.reset();
    });

    document.getElementById('adminNoticeForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await fetch('/api/announcements', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ title: document.getElementById('noticeTitle').value, content: document.getElementById('noticeContent').value })
        });
        if (res.ok) { document.getElementById('adminNoticeForm')?.reset(); loadAdminToolData('adminContentModal'); }
    });

    document.getElementById('adminAcademicsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await fetch('/api/academics', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ course_code: document.getElementById('acadCourse').value, title: document.getElementById('acadTitle').value, resource_url: document.getElementById('acadUrl').value })
        });
        if (res.ok) { document.getElementById('adminAcademicsForm')?.reset(); loadAdminToolData('adminContentModal'); }
    });

    document.getElementById('adminEventsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await fetch('/api/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ title: document.getElementById('eventTitle').value, event_date: document.getElementById('eventDate').value, location: document.getElementById('eventLocation').value, description: document.getElementById('eventDesc').value })
        });
        if (res.ok) { document.getElementById('adminEventsForm')?.reset(); loadAdminToolData('adminContentModal'); }
    });

    document.getElementById('adminFinanceForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const res = await fetch('/api/finance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({ type: document.getElementById('finType').value, amount: parseFloat(document.getElementById('finAmount').value), description: document.getElementById('finDesc').value })
        });
        if (res.ok) { alert('Transaction recorded!'); document.getElementById('adminFinanceForm')?.reset(); }
    });

    updateUI();
});

// PWA Install Prompt & Leadership Handover Extension
(function initPwaAndHandover() {
    let deferredPrompt = null;

    window.addEventListener('beforeinstallprompt', (e) => { window.deferredPwaPrompt = e;
        deferredPrompt = e;
        const installBtn = document.getElementById('btnInstallPwa');
        if (installBtn) installBtn.style.display = 'inline-block';
    });

    document.addEventListener('click', async (e) => {
        if (e.target && e.target.id === 'btnInstallPwa' && deferredPrompt) {
            deferredPrompt.prompt();
            await deferredPrompt.userChoice;
            deferredPrompt = null;
            e.target.style.display = 'none';
        }

        const adminCard = e.target.closest('.admin-subcard');
        if (adminCard && adminCard.getAttribute('data-admin-tool') === 'adminHandoverModal') {
            loadHandoverData();
        }
    });

    async function loadHandoverData() {
        const token = localStorage.getItem('mocusma_token');
        const headers = { 'Authorization': 'Bearer ' + token };
        const [uRes, hRes] = await Promise.all([
            fetch('/api/admin/users', { headers }),
            fetch('/api/admin/handover', { headers })
        ]);
        const [users, history] = await Promise.all([uRes.json(), hRes.json()]);

        const selectEl = document.getElementById('handoverIncomingUser');
        if (selectEl && Array.isArray(users)) {
            selectEl.innerHTML = users
                .filter(u => u.role !== 'Super Admin')
                .map(u => `<option value="${u.id}">${u.full_name} (${u.membership_number}) — Current: ${u.role}</option>`)
                .join('');
        }

        const histDiv = document.getElementById('handoverHistoryList');
        if (histDiv && Array.isArray(history)) {
            histDiv.innerHTML = history.length ? history.map(h => `
                <div class="user-row" style="font-size:0.84rem;">
                    <strong style="color:var(--emerald);">[${h.academic_term}] ${h.office_role}</strong><br>
                    <span>Outgoing: ${h.outgoing_leader}</span><br>
                    <span>Incoming: <strong>${h.incoming_leader}</strong></span><br>
                    <small style="color:var(--text-muted);">Authorized by ${h.authorized_by} • ${new Date(h.created_at).toLocaleDateString()}</small>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No leadership handovers recorded yet.</p>';
        }
    }

    const handoverForm = document.getElementById('handoverForm');
    if (handoverForm) {
        handoverForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const msg = document.getElementById('handoverMsg');
            const res = await fetch('/api/admin/handover', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    academic_term: document.getElementById('handoverTerm').value,
                    office_role: document.getElementById('handoverRole').value,
                    incoming_user_id: parseInt(document.getElementById('handoverIncomingUser').value, 10)
                })
            });
            const data = await res.json();
            msg.style.color = res.ok ? '#10b981' : '#ef4444';
            msg.innerText = res.ok ? `Handover complete! ${data.incoming_leader} is now ${data.office_role}.` : data.error;
            if (res.ok) {
                handoverForm.reset();
                loadHandoverData();
            }
        });
    }
})();


// Dedicated Executive Operations Workspaces Extension
(function initDedicatedLeaderWorkspaces() {
    const roleDashConfigs = {
        'President': {
            title: '👑 PRESIDENT EXECUTIVE DASHBOARD',
            sub: 'Executive Oversight, Welfare Approvals & Financial Accountability',
            cards: [
                { icon: '🤝', name: 'Welfare Approvals', desc: 'Review & approve student support', action: 'open-dedicated', target: 'ministerWelfareModal' },
                { icon: '📢', name: 'Executive Notices', desc: 'Publish official club notices', action: 'open-dedicated', target: 'secretaryNoticeModal' },
                { icon: '📅', name: 'Schedule Events', desc: 'Create events & track RSVPs', action: 'open-dedicated', target: 'secretaryEventModal' },
                { icon: '💳', name: 'Treasury Overview', desc: 'Inspect net balance & ledger', action: 'trigger-card', target: 'cardFinance' },
                { icon: '📜', name: 'Activity Audit Logs', desc: 'Monitor leadership actions', action: 'open-admin-tool', target: 'adminAuditModal' }
            ]
        },
        'General Secretary': {
            title: '📝 GENERAL SECRETARY SECRETARIAT',
            sub: 'Official Communications, Event Attendance & Member Records',
            cards: [
                { icon: '📢', name: 'Publish Notices', desc: 'Post & manage announcements', action: 'open-dedicated', target: 'secretaryNoticeModal' },
                { icon: '📅', name: 'Schedule & Events', desc: 'Create events & export attendance', action: 'open-dedicated', target: 'secretaryEventModal' },
                { icon: '👥', name: 'Member Directory', desc: 'View registered club members', action: 'open-admin-tool', target: 'adminUsersModal' }
            ]
        },
        'Treasurer': {
            title: '💰 TREASURER TREASURY DESK',
            sub: 'Dedicated Income & Expense Entry, Net Balance & Audit Exports',
            cards: [
                { icon: '➕', name: 'Record Income / Expense', desc: 'Open Treasury transaction form', action: 'open-dedicated', target: 'treasurerTxModal' },
                { icon: '💳', name: 'Balance & Ledger', desc: 'View net balance & export CSV', action: 'trigger-card', target: 'cardFinance' }
            ]
        },
        'Minister': {
            title: '🎓 MINISTERIAL OPERATIONS DESK',
            sub: 'Student Welfare Support, Academic Resources & Club Activities',
            cards: [
                { icon: '🤝', name: 'Welfare Support Desk', desc: 'Approve student welfare requests', action: 'open-dedicated', target: 'ministerWelfareModal' },
                { icon: '📖', name: 'Academic Uploads', desc: 'Share past papers & study notes', action: 'open-dedicated', target: 'ministerAcademicsModal' },
                { icon: '📅', name: 'Event Coordination', desc: 'Schedule events & check RSVPs', action: 'open-dedicated', target: 'secretaryEventModal' }
            ]
        }
    };

    function refreshLeaderGrid() {
        const role = localStorage.getItem('mocusma_role');
        const cfg = roleDashConfigs[role];
        const grid = document.getElementById('leaderDashGrid');
        if (cfg && grid) {
            grid.innerHTML = cfg.cards.map(c => `
                <div class="card role-dash-card" data-action="${c.action}" data-target="${c.target}">
                    <div class="card-icon">${c.icon}</div>
                    <h3>${c.name}</h3>
                    <p>${c.desc}</p>
                </div>
            `).join('');
        }
    }

    async function loadDedicatedModalData(modalId) {
        const token = localStorage.getItem('mocusma_token');
        const headers = { 'Authorization': 'Bearer ' + token };

        if (modalId === 'secretaryNoticeModal') {
            const data = await (await fetch('/api/announcements')).json();
            document.getElementById('dedManageNoticesList').innerHTML = data.length ? data.map(n => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border-color); font-size:0.84rem;">
                    <span>${n.title}</span>
                    <button class="btn-outline ded-del-btn" data-type="announcements" data-id="${n.id}" data-modal="secretaryNoticeModal" style="min-height:28px; padding:2px 8px; color:#ef4444; border-color:#ef4444;">Delete</button>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No notices yet.</p>';
        } else if (modalId === 'secretaryEventModal') {
            const data = await (await fetch('/api/events')).json();
            document.getElementById('dedManageEventsList').innerHTML = data.length ? data.map(ev => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border-color); font-size:0.84rem;">
                    <span>${ev.title} (${ev.rsvp_count || 0} RSVPs)</span>
                    <button class="btn-outline ded-del-btn" data-type="events" data-id="${ev.id}" data-modal="secretaryEventModal" style="min-height:28px; padding:2px 8px; color:#ef4444; border-color:#ef4444;">Delete</button>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No events yet.</p>';
        } else if (modalId === 'ministerAcademicsModal') {
            const data = await (await fetch('/api/academics')).json();
            document.getElementById('dedManageAcademicsList').innerHTML = data.length ? data.map(a => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border-color); font-size:0.84rem;">
                    <span>[${a.course_code}] ${a.title}</span>
                    <button class="btn-outline ded-del-btn" data-type="academics" data-id="${a.id}" data-modal="ministerAcademicsModal" style="min-height:28px; padding:2px 8px; color:#ef4444; border-color:#ef4444;">Delete</button>
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No resources yet.</p>';
        } else if (modalId === 'ministerWelfareModal') {
            const res = await fetch('/api/admin/welfare', { headers });
            const wData = await res.json();
            document.getElementById('dedWelfareList').innerHTML = Array.isArray(wData) && wData.length ? wData.map(w => `
                <div class="user-row">
                    <strong>${w.tracking_code}</strong> — ${w.category} (<span style="color:${w.status === 'Approved' ? '#10b981' : '#f59e0b'};">${w.status}</span>)<br>
                    <small style="color:var(--text-muted);">${w.full_name || 'Member'}: ${w.description}</small><br>
                    ${w.status !== 'Approved' ? `<button class="btn ded-approve-welfare-btn" data-id="${w.id}" style="min-height:34px; padding:4px 12px; margin-top:6px;">Approve Request</button>` : ''}
                </div>
            `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No welfare requests.</p>';
        }
    }

    // Refresh custom grid whenever login or page load occurs
    setTimeout(refreshLeaderGrid, 100);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(refreshLeaderGrid, 400));

    document.addEventListener('click', async (e) => {
        const token = localStorage.getItem('mocusma_token');
        const roleCard = e.target.closest('.role-dash-card');
        if (roleCard && roleCard.getAttribute('data-action') === 'open-dedicated') {
            const mId = roleCard.getAttribute('data-target');
            const el = document.getElementById(mId);
            if (el) el.style.display = 'flex';
            loadDedicatedModalData(mId);
            return;
        }

        if (e.target.classList.contains('ded-del-btn')) {
            if (!confirm('Delete this item?')) return;
            const type = e.target.getAttribute('data-type');
            const id = e.target.getAttribute('data-id');
            const mId = e.target.getAttribute('data-modal');
            const res = await fetch(`/api/${type}/${id}`, { method: 'DELETE', headers: { 'Authorization': 'Bearer ' + token } });
            if (res.ok) loadDedicatedModalData(mId);
            return;
        }

        if (e.target.classList.contains('ded-approve-welfare-btn')) {
            const id = e.target.getAttribute('data-id');
            const res = await fetch(`/api/admin/welfare/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
                body: JSON.stringify({ status: 'Approved' })
            });
            if (res.ok) loadDedicatedModalData('ministerWelfareModal');
            return;
        }
    });

    // Dedicated Form Submissions
    document.getElementById('dedicatedFinanceForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('dedFinMsg');
        const res = await fetch('/api/finance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({
                type: document.getElementById('dedFinType').value,
                amount: parseFloat(document.getElementById('dedFinAmount').value),
                description: document.getElementById('dedFinDesc').value
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? `Authorized & Saved! Code: ${data.transaction_code}` : data.error;
        if (res.ok) document.getElementById('dedicatedFinanceForm')?.reset();
    });

    document.getElementById('dedicatedNoticeForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('dedNoticeMsg');
        const res = await fetch('/api/announcements', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({
                title: document.getElementById('dedNoticeTitle').value,
                content: document.getElementById('dedNoticeContent').value
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? 'Official notice published!' : data.error;
        if (res.ok) { document.getElementById('dedicatedNoticeForm')?.reset(); loadDedicatedModalData('secretaryNoticeModal'); }
    });

    document.getElementById('dedicatedEventForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('dedEventMsg');
        const res = await fetch('/api/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({
                title: document.getElementById('dedEventTitle').value,
                event_date: document.getElementById('dedEventDate').value,
                location: document.getElementById('dedEventLocation').value,
                description: document.getElementById('dedEventDesc').value
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? 'Club event scheduled!' : data.error;
        if (res.ok) { document.getElementById('dedicatedEventForm')?.reset(); loadDedicatedModalData('secretaryEventModal'); }
    });

    document.getElementById('dedicatedAcademicsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('dedAcadMsg');
        const res = await fetch('/api/academics', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
            body: JSON.stringify({
                course_code: document.getElementById('dedAcadCourse').value,
                title: document.getElementById('dedAcadTitle').value,
                resource_url: document.getElementById('dedAcadUrl').value
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? 'Academic resource uploaded!' : data.error;
        if (res.ok) { document.getElementById('dedicatedAcademicsForm')?.reset(); loadDedicatedModalData('ministerAcademicsModal'); }
    });
})();
(function initHeaderControls() {
    async function refreshNotificationBadge() {
        try {
            const res = await fetch('/api/announcements');
            const notices = await res.json();
            const badge = document.getElementById('notifBadge');
            if (badge && Array.isArray(notices)) badge.innerText = notices.length;
        } catch (e) {}
    }

    function syncHeaderButtons() {
        const token = localStorage.getItem('mocusma_token');
        const name = localStorage.getItem('mocusma_name');
        const role = localStorage.getItem('mocusma_role');
        const memNo = localStorage.getItem('mocusma_mem');
        const authDiv = document.getElementById('authButtons');
        const statusEl = document.getElementById('userStatus');
        const theme = localStorage.getItem('mocusma_theme') || 'dark';
        const themeLabel = theme === 'dark' ? '☀️ Light' : '🌙 Dark';
        if (!authDiv) return;

        if (token && name) {
            if (statusEl) statusEl.innerText = `${name} • ${role} (${memNo})`;
            if (authDiv) authDiv.innerHTML = `
                <button id="btnHeaderNotifications" class="header-icon-btn" title="Notifications">🔔 <span id="notifBadge" class="notif-count">0</span></button>
                <button id="btnOpenProfile" class="header-icon-btn" title="Account Settings">⚙️ Account Settings</button>
                <button id="btnThemeToggle" class="header-icon-btn" title="Switch Theme">${themeLabel}</button>
                <button id="btnLogout" class="btn-outline" style="min-height:40px; padding:8px 14px;">🚪 Logout</button>
            `;
        } else {
            if (statusEl) statusEl.innerText = 'Public Visitor';
            if (authDiv) authDiv.innerHTML = `
                <button id="btnHeaderNotifications" class="header-icon-btn" title="Notifications">🔔 <span id="notifBadge" class="notif-count">0</span></button>
                <button id="btnThemeToggle" class="header-icon-btn" title="Switch Theme">${themeLabel}</button>
                <button id="btnOpenLogin" class="btn" style="min-height:40px;">Login</button>
                <button id="btnOpenRegister" class="btn-outline" style="min-height:40px;">Register</button>
            `;
        }
        refreshNotificationBadge();
    }

    setTimeout(syncHeaderButtons, 150);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(syncHeaderButtons, 450));
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnLogout') setTimeout(syncHeaderButtons, 50);
        if (e.target.closest('#btnHeaderNotifications')) document.getElementById('cardNotices')?.click();
    });
})();

// B. Sidebar Navigation Controller
(function initSidebarNavigation() {
    function syncSidebarVisibility() {
        const role = localStorage.getItem('mocusma_role') || '';
        const isSuperAdmin = role === 'Super Admin';
        const canViewAudit = ['Super Admin', 'President', 'Audit Committee'].includes(role);

        document.querySelectorAll('.admin-only-nav').forEach(btn => {
            btn.style.display = isSuperAdmin ? 'flex' : 'none';
        });
        document.querySelectorAll('.leader-audit-nav').forEach(btn => {
            btn.style.display = canViewAudit ? 'flex' : 'none';
        });
    }

    setTimeout(syncSidebarVisibility, 160);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(syncSidebarVisibility, 460));

    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnLogout') setTimeout(syncSidebarVisibility, 60);

        // Mobile Sidebar Open/Close
        if (e.target.closest('#btnToggleSidebar')) {
            document.getElementById('mocusmaSidebar')?.classList.add('open');
            return;
        }
        if (e.target.closest('#btnCloseSidebar')) {
            document.getElementById('mocusmaSidebar')?.classList.remove('open');
            return;
        }

        // Sidebar Link Navigation
        const navBtn = e.target.closest('.sidebar-link');
        if (navBtn) {
            document.querySelectorAll('.sidebar-link').forEach(b => b.classList.remove('active'));
            navBtn.classList.add('active');
            document.getElementById('mocusmaSidebar')?.classList.remove('open');

            const target = navBtn.getAttribute('data-nav');
            if (target === 'dashboard') {
                window.scrollTo({ top: 0, behavior: 'smooth' });
            } else if (target === 'support') {
                const role = localStorage.getItem('mocusma_role');
                if (role === 'Super Admin') {
                    const subCard = document.querySelector('.admin-subcard[data-admin-tool="adminSupportModal"]');
                    if (subCard) subCard.click();
                } else {
                    document.getElementById('cardReportIssue')?.click();
                }
            } else {
                const subCard = document.querySelector(`.admin-subcard[data-admin-tool="${target}"]`);
                if (subCard) subCard.click();
            }
        }
    });
})();

// C. Live System Admin KPI Metrics Loader
(function initAdminKpiLoader() {
    async function refreshAdminStats() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        if (!token || role !== 'Super Admin') return;

        try {
            const res = await fetch('/api/admin/stats', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const s = await res.json();

            const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
            setVal('statTotalUsers', s.totalUsers);
            setVal('statActiveUsers', s.activeUsers);
            setVal('statPendingAccounts', s.pendingAccounts);
            setVal('statSystemRoles', s.systemRoles);
            setVal('statSecurityAlerts', s.securityAlerts);
            setVal('statBackupStatus', s.backupStatus);
        } catch (e) {}
    }

    setTimeout(refreshAdminStats, 200);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(refreshAdminStats, 500));
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnDownloadFullBackup' || e.target.classList.contains('save-role-btn') || e.target.classList.contains('del-user-btn')) {
            setTimeout(refreshAdminStats, 600);
        }
    });
})();

// Sidebar Expand/Collapse, Active Page & Mobile Drawer Controller
(function initSidebarEnhanced() {
    const sidebar = document.getElementById('mocusmaSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    const collapseBtn = document.getElementById('btnCollapseSidebar');

    if (sidebar && localStorage.getItem('mocusma_sidebar_collapsed') === 'true' && window.innerWidth > 860) {
        sidebar.classList.add('collapsed');
        if (collapseBtn) collapseBtn.innerText = '▶';
    }

    function closeMobileDrawer() {
        sidebar?.classList.remove('open');
        backdrop?.classList.remove('show');
    }

    document.addEventListener('click', (e) => {
        // Desktop Expand / Collapse Toggle
        if (e.target.closest('#btnCollapseSidebar') && sidebar) {
            const isCollapsed = sidebar.classList.toggle('collapsed');
            localStorage.setItem('mocusma_sidebar_collapsed', isCollapsed);
            if (collapseBtn) collapseBtn.innerText = isCollapsed ? '▶' : '◀';
            return;
        }

        // Mobile Drawer Open
        if (e.target.closest('#btnToggleSidebar')) {
            sidebar?.classList.add('open');
            backdrop?.classList.add('show');
            return;
        }

        // Mobile Drawer Close (X button or Backdrop tap)
        if (e.target.closest('#btnCloseSidebar') || e.target.id === 'sidebarBackdrop') {
            closeMobileDrawer();
            return;
        }

        // Reset Active Page back to Dashboard when modals close
        if (e.target.classList.contains('close-btn') || e.target.classList.contains('modal-overlay')) {
            document.querySelectorAll('.sidebar-link').forEach(b => b.classList.remove('active'));
            document.querySelector('.sidebar-link[data-nav="dashboard"]')?.classList.add('active');
        }
    });
})();

// Header Design Controller (Breadcrumbs, Global Search, Avatar & Account Dropdown Menu)
(function initHeaderDesign() {
    function updateHeaderIdentity() {
        const token = localStorage.getItem('mocusma_token');
        const name = localStorage.getItem('mocusma_name');
        const role = localStorage.getItem('mocusma_role');
        const memNo = localStorage.getItem('mocusma_mem');

        const nameEl = document.getElementById('headerUserName');
        const roleEl = document.getElementById('headerUserRole');
        const avatarEl = document.getElementById('headerAvatar');
        const crumbSec = document.getElementById('crumbSection');
        const guestItems = document.getElementById('accountMenuGuestItems');
        const authItems = document.getElementById('accountMenuAuthItems');

        if (token && name) {
            if (nameEl) nameEl.innerText = name;
            if (roleEl) roleEl.innerText = `${role} (${memNo})`;
            if (avatarEl) avatarEl.innerText = name.trim().charAt(0).toUpperCase();
            if (crumbSec) crumbSec.innerText = role;
            if (guestItems) guestItems.style.display = 'none';
            if (authItems) authItems.style.display = 'block';
        } else {
            if (nameEl) nameEl.innerText = 'Public Visitor';
            if (roleEl) roleEl.innerText = 'Guest Access';
            if (avatarEl) avatarEl.innerText = '👤';
            if (crumbSec) crumbSec.innerText = 'Portal';
            if (guestItems) guestItems.style.display = 'block';
            if (authItems) authItems.style.display = 'none';
        }
    }

    function setHeaderPageTitle(title) {
        const titleEl = document.getElementById('headerPageTitle');
        const crumbEl = document.getElementById('crumbCurrent');
        if (titleEl) titleEl.innerText = title;
        if (crumbEl) crumbEl.innerText = title;
    }

    setTimeout(updateHeaderIdentity, 180);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(updateHeaderIdentity, 480));

    // Global Header Search filters dashboard cards in real time
    document.addEventListener('input', (e) => {
        if (e.target.id === 'globalHeaderSearch') {
            const q = e.target.value.toLowerCase().trim();
            document.querySelectorAll('.grid-cards .card, .kpi-grid .kpi-card').forEach(card => {
                const text = card.innerText.toLowerCase();
                card.style.display = text.includes(q) ? '' : 'none';
            });
        }
    });

    document.addEventListener('click', (e) => {
        const dropdown = document.getElementById('accountDropdownMenu');

        // Toggle Account Dropdown Menu
        if (e.target.closest('#btnAccountMenuToggle')) {
            dropdown?.classList.toggle('show');
            return;
        }

        // Close dropdown if clicking outside
        if (!e.target.closest('#accountMenuWrapper')) {
            dropdown?.classList.remove('show');
        }

        if (e.target.id === 'btnLogout') {
            setTimeout(updateHeaderIdentity, 80);
        }

        if (e.target.id === 'btnDropdownPassword') {
            dropdown?.classList.remove('show');
            document.getElementById('btnOpenProfile')?.click();
        }

        // Sync Page Title & Breadcrumb when clicking Sidebar items or Dashboard Cards
        const navBtn = e.target.closest('.sidebar-link');
        if (navBtn) {
            const label = navBtn.querySelector('.nav-label')?.innerText || 'Dashboard';
            setHeaderPageTitle(label);
        }

        const subCard = e.target.closest('.admin-subcard');
        if (subCard) {
            const heading = subCard.querySelector('h3, .kpi-label')?.innerText || 'Dashboard';
            setHeaderPageTitle(heading);
        }

        if (e.target.classList.contains('close-btn') || e.target.classList.contains('modal-overlay')) {
            setHeaderPageTitle('Dashboard');
        }
    });
})();

// Modern Enterprise SaaS Analytics Charts Renderer
(function initSaasCharts() {
    async function renderAnalyticsCharts() {
        const token = localStorage.getItem('mocusma_token');
        const section = document.getElementById('saasAnalyticsSection');
        if (!token || !section) {
            if (section) section.style.display = 'none';
            return;
        }

        try {
            const res = await fetch('/api/admin/analytics', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            section.style.display = 'block';

            // 1. Horizontal Progress Bar Chart for Roles Distribution
            const rolesDiv = document.getElementById('rolesBarChart');
            const totalUsers = data.rolesDistribution.reduce((acc, r) => acc + r.count, 0) || 1;
            rolesDiv.innerHTML = data.rolesDistribution.map(r => {
                const pct = Math.round((r.count / totalUsers) * 100);
                return `
                    <div class="bar-row">
                        <div class="bar-meta">
                            <span>${r.role}</span>
                            <span style="color: var(--emerald);">${r.count} (${pct}%)</span>
                        </div>
                        <div class="bar-track">
                            <div class="bar-fill" style="width: ${pct}%;"></div>
                        </div>
                    </div>
                `;
            }).join('');

            // 2. SVG / Conic-Gradient Donut Chart for Account Status
            const statusDiv = document.getElementById('statusDonutChart');
            let active = 0, pending = 0, suspended = 0;
            data.statusDistribution.forEach(s => {
                if (s.status === 'Active') active = s.count;
                else if (s.status === 'Pending') pending = s.count;
                else suspended += s.count;
            });
            const sum = active + pending + suspended || 1;
            const activeDeg = Math.round((active / sum) * 360);
            const pendingDeg = activeDeg + Math.round((pending / sum) * 360);

            statusDiv.innerHTML = `
                <div class="donut-wrap">
                    <div class="donut-ring" style="background: conic-gradient(#10b981 0deg ${activeDeg}deg, #f59e0b ${activeDeg}deg ${pendingDeg}deg, #ef4444 ${pendingDeg}deg 360deg);">
                        <div class="donut-hole">
                            <span>${active + pending + suspended}</span>
                            <small style="font-size:0.65rem; color:var(--text-muted); font-weight:600;">USERS</small>
                        </div>
                    </div>
                    <div class="donut-legend">
                        <div class="legend-item"><span class="legend-dot" style="background:#10b981;"></span> Active: ${active}</div>
                        <div class="legend-item"><span class="legend-dot" style="background:#f59e0b;"></span> Pending: ${pending}</div>
                        <div class="legend-item"><span class="legend-dot" style="background:#ef4444;"></span> Suspended: ${suspended}</div>
                    </div>
                </div>
            `;
        } catch (e) {}
    }

    setTimeout(renderAnalyticsCharts, 250);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(renderAnalyticsCharts, 550));
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnLogout') {
            const sec = document.getElementById('saasAnalyticsSection');
            if (sec) sec.style.display = 'none';
        }
    });
})();

// President Executive Dashboard Upgrade (Live Executive KPIs & Outline Icons)
(function initPresidentDashboard() {
    async function loadPresidentExecutiveView() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const leaderSection = document.getElementById('leaderDashboardSection');
        const grid = document.getElementById('leaderDashGrid');

        if (!token || role !== 'President' || !leaderSection || !grid) return;

        // Hakikisha Executive KPI strip ipo juu ya grid ya Rais
        let kpiStrip = document.getElementById('presidentKpiStrip');
        if (!kpiStrip) {
            kpiStrip = document.createElement('div');
            kpiStrip.id = 'presidentKpiStrip';
            kpiStrip.className = 'kpi-grid';
            kpiStrip.style.marginBottom = '16px';
            grid.parentNode.insertBefore(kpiStrip, grid);
        }

        try {
            const res = await fetch('/api/president/overview', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (res.ok) {
                const stats = await res.json();
                kpiStrip.innerHTML = `
                    <div class="kpi-card">
                        <div class="kpi-top"><span class="kpi-label">Active Members</span><span class="kpi-icon">👥</span></div>
                        <div class="kpi-value">${stats.activeMembers}</div>
                        <div class="kpi-sub">Active members</div>
                    </div>
                    <div class="kpi-card">
                        <div class="kpi-top"><span class="kpi-label">Pending Welfare</span><span class="kpi-icon">⏳</span></div>
                        <div class="kpi-value" style="color:#f59e0b;">${stats.pendingWelfare}</div>
                        <div class="kpi-sub">Awaiting approval</div>
                    </div>
                    <div class="kpi-card">
                        <div class="kpi-top"><span class="kpi-label">Treasury Balance</span><span class="kpi-icon">💳</span></div>
                        <div class="kpi-value" style="color:var(--emerald); font-size:1.25rem;">TZS ${stats.netBalance.toLocaleString()}</div>
                        <div class="kpi-sub">Current club net balance</div>
                    </div>
                    <div class="kpi-card">
                        <div class="kpi-top"><span class="kpi-label">Club Events</span><span class="kpi-icon">📅</span></div>
                        <div class="kpi-value">${stats.totalEvents}</div>
                        <div class="kpi-sub">Scheduled club events</div>
                    </div>
                `;
            }
        } catch (e) {}

        // Weka Kadi 5 Kuu za Rais zenye Minimal Outline SVG Icons
        grid.innerHTML = `
            <div class="card role-dash-card" data-action="open-dedicated" data-target="ministerWelfareModal">
                <div class="card-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></div>
                <h3>Welfare Approvals</h3>
                <p>Review and approve student welfare requests</p>
            </div>
            <div class="card role-dash-card" data-action="open-dedicated" data-target="secretaryNoticeModal">
                <div class="card-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg></div>
                <h3>Executive Notices</h3>
                <p>Publish official MoCUSMA announcements</p>
            </div>
            <div class="card role-dash-card" data-action="open-dedicated" data-target="secretaryEventModal">
                <div class="card-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg></div>
                <h3>Schedule Events</h3>
                <p>Schedule events and track member attendance</p>
            </div>
            <div class="card role-dash-card" data-action="trigger-card" data-target="cardFinance">
                <div class="card-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg></div>
                <h3>Treasury Overview</h3>
                <p>Inspect net balance and financial ledger</p>
            </div>
            <div class="card role-dash-card" data-action="open-admin-tool" data-target="adminAuditModal">
                <div class="card-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg></div>
                <h3>Audit Logs</h3>
                <p>Monitor complete system activity logs</p>
            </div>
        `;
    }

    setTimeout(loadPresidentExecutiveView, 300);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadPresidentExecutiveView, 600));
})();

// Instant Audit Logs Loader (Zero Delay)
(function initInstantAuditLogs() {
    let fastAuditCache = [];

    function drawAuditItems(list) {
        const auditDiv = document.getElementById('adminAuditList');
        if (!auditDiv) return;
        const q = (document.getElementById('searchAuditInput')?.value || '').toLowerCase().trim();
        const filtered = list.filter(log =>
            (log.actor_name || '').toLowerCase().includes(q) ||
            (log.action || '').toLowerCase().includes(q)
        );
        auditDiv.innerHTML = filtered.length ? filtered.map(log => `
            <div class="user-row" style="font-size:0.83rem;">
                <strong style="color:var(--emerald);">${log.actor_name}</strong>: ${log.action}<br>
                <small style="color:var(--text-muted);">${new Date(log.created_at).toLocaleString()}</small>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No audit logs recorded yet.</p>';
    }

    async function fetchAndRenderAuditNow() {
        const token = localStorage.getItem('mocusma_token');
        const auditDiv = document.getElementById('adminAuditList');
        if (!token || !auditDiv) return;

        // Onyesha cache mara moja kama ipo (0ms response)
        if (fastAuditCache.length > 0) {
            drawAuditItems(fastAuditCache);
        }

        try {
            const res = await fetch('/api/admin/audit-logs', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            const data = await res.json();
            if (!res.ok) {
                auditDiv.innerHTML = `<p style="color:#ef4444; font-size:0.85rem;">Error: ${data.error}</p>`;
                return;
            }
            fastAuditCache = Array.isArray(data) ? data : [];
            drawAuditItems(fastAuditCache);
        } catch (err) {
            auditDiv.innerHTML = '<p style="color:#ef4444; font-size:0.85rem;">Unable to reach the server. Please verify that the server is running.</p>';
        }
    }

    // Pakia data mapema (Prefetch) mara tu baada ya kuingia
    setTimeout(fetchAndRenderAuditNow, 350);

    document.addEventListener('click', (e) => {
        const trigger = e.target.closest('[data-admin-tool="adminAuditModal"], [data-target="adminAuditModal"], [data-nav="adminAuditModal"]');
        if (trigger) {
            fetchAndRenderAuditNow();
        }
    });

    document.addEventListener('input', (e) => {
        if (e.target.id === 'searchAuditInput' && fastAuditCache.length > 0) {
            drawAuditItems(fastAuditCache);
        }
    });
})();


// =========================================================================
// SIDEBAR-ONLY NAVIGATION & ROLE-BASED STATISTICS MATRIX CONTROLLER
// =========================================================================
(function initSidebarOnlyAndMatrix() {
    const ICONS = {
        dashboard: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>',
        users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
        lock: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
        shield: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
        audit: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
        db: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>',
        refresh: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
        handover: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>',
        support: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
        welfare: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
        notice: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
        event: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
        finance: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
        book: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
        id: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M14 10h4"/><path d="M14 14h4"/></svg>'
    };

    const SIDEBAR_MENUS = {
        'Super Admin': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'User Management', icon: ICONS.users, type: 'admin-modal', target: 'adminUsersModal' },
            { label: 'Roles & Permissions', icon: ICONS.lock, type: 'admin-modal', target: 'adminRolesModal' },
            { label: 'Security Management', icon: ICONS.shield, type: 'admin-modal', target: 'adminSecurityModal' },
            { label: 'Audit Logs', icon: ICONS.audit, type: 'admin-modal', target: 'adminAuditModal' },
            { label: 'Backup Management', icon: ICONS.db, type: 'admin-modal', target: 'adminBackupModal' },
            { label: 'System Updates', icon: ICONS.refresh, type: 'admin-modal', target: 'adminUpdatesModal' },
            { label: 'Term Handover', icon: ICONS.handover, type: 'admin-modal', target: 'adminHandoverModal' },
            { label: 'Technical Support', icon: ICONS.support, type: 'admin-modal', target: 'adminSupportModal' }
        ],
        'President': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'Welfare Approvals', icon: ICONS.welfare, type: 'dedicated-modal', target: 'ministerWelfareModal' },
            { label: 'Executive Notices', icon: ICONS.notice, type: 'dedicated-modal', target: 'secretaryNoticeModal' },
            { label: 'Schedule Events', icon: ICONS.event, type: 'dedicated-modal', target: 'secretaryEventModal' },
            { label: 'Treasury Overview', icon: ICONS.finance, type: 'finance' },
            { label: 'Audit Logs', icon: ICONS.audit, type: 'admin-modal', target: 'adminAuditModal' },
            { label: 'My Digital ID', icon: ICONS.id, type: 'profile' }
        ],
        'General Secretary': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'Publish Notices', icon: ICONS.notice, type: 'dedicated-modal', target: 'secretaryNoticeModal' },
            { label: 'Schedule Events', icon: ICONS.event, type: 'dedicated-modal', target: 'secretaryEventModal' },
            { label: 'Member Directory', icon: ICONS.users, type: 'admin-modal', target: 'adminUsersModal' },
            { label: 'Event Attendance', icon: ICONS.book, type: 'events' },
            { label: 'My Digital ID', icon: ICONS.id, type: 'profile' }
        ],
        'Treasurer': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'Record Transaction', icon: ICONS.finance, type: 'dedicated-modal', target: 'treasurerTxModal' },
            { label: 'Balance & Ledger', icon: ICONS.audit, type: 'finance' },
            { label: 'My Digital ID', icon: ICONS.id, type: 'profile' }
        ],
        'Minister': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'Welfare Support Desk', icon: ICONS.welfare, type: 'dedicated-modal', target: 'ministerWelfareModal' },
            { label: 'Academic Uploads', icon: ICONS.book, type: 'dedicated-modal', target: 'ministerAcademicsModal' },
            { label: 'Event Coordination', icon: ICONS.event, type: 'dedicated-modal', target: 'secretaryEventModal' },
            { label: 'My Digital ID', icon: ICONS.id, type: 'profile' }
        ],
        'Audit Committee': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'Financial Ledger', icon: ICONS.finance, type: 'finance' },
            { label: 'Security Audit Trail', icon: ICONS.audit, type: 'admin-modal', target: 'adminAuditModal' },
            { label: 'My Digital ID', icon: ICONS.id, type: 'profile' }
        ],
        'Member': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'My Digital ID & Profile', icon: ICONS.id, type: 'profile' },
            { label: 'Submit Welfare Request', icon: ICONS.welfare, type: 'modal', target: 'welfareModal' },
            { label: 'Academic Resources', icon: ICONS.book, type: 'academics' },
            { label: 'Events & RSVPs', icon: ICONS.event, type: 'events' },
            { label: 'Official Notices', icon: ICONS.notice, type: 'notices' },
            { label: 'Technical Support', icon: ICONS.support, type: 'modal', target: 'userSupportModal' }
        ],
        'Public': [
            { label: 'Dashboard', icon: ICONS.dashboard, type: 'dashboard' },
            { label: 'Official Notices', icon: ICONS.notice, type: 'notices' },
            { label: 'Academics', icon: ICONS.book, type: 'academics' },
            { label: 'Events', icon: ICONS.event, type: 'events' },
            { label: 'Register (Member)', icon: ICONS.id, type: 'modal', target: 'registerModal' }
        ]
    };

    function renderDynamicSidebar() {
        const nav = document.getElementById('dynamicSidebarNav');
        if (!nav) return;
        const token = localStorage.getItem('mocusma_token');
        const role = (token && localStorage.getItem('mocusma_role')) ? localStorage.getItem('mocusma_role') : 'Public';
        const items = SIDEBAR_MENUS[role] || SIDEBAR_MENUS['Public'];

        nav.innerHTML = items.map((item, idx) => `
            <button class="sidebar-link ${idx === 0 ? 'active' : ''}" data-type="${item.type}" data-target="${item.target || ''}" title="${item.label}">
                <span class="nav-ico">${item.icon}</span>
                <span class="nav-label">${item.label}</span>
            </button>
        `).join('');
    }

    async function renderRoleStatsMatrix() {
        const grid = document.getElementById('roleStatsMatrixGrid');
        const badge = document.getElementById('matrixRoleBadge');
        if (!grid) return;

        const token = localStorage.getItem('mocusma_token');
        const headers = token ? { 'Authorization': 'Bearer ' + token } : {};

        try {
            const res = await fetch('/api/workspace/metrics', { headers });
            if (!res.ok) return;
            const data = await res.json();
            if (badge) badge.innerText = `${data.role} Access`;

            const toneColors = {
                emerald: 'var(--emerald)',
                amber: '#f59e0b',
                red: '#ef4444',
                default: 'var(--text-main)'
            };

            grid.innerHTML = (data.matrix || []).map(m => `
                <div class="kpi-card" style="padding: 14px 16px;">
                    <div class="kpi-top" style="margin-bottom: 6px;">
                        <span class="kpi-label">${m.label}</span>
                    </div>
                    <div class="kpi-value" style="font-size: 1.35rem; color: ${toneColors[m.tone] || 'var(--text-main)'};">${m.value}</div>
                    <div class="kpi-sub">${m.sub}</div>
                </div>
            `).join('');
        } catch (e) {}
    }

    // Handle Sidebar-Only Navigation Clicks
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('.sidebar-link');
        if (!btn) return;

        document.querySelectorAll('.sidebar-link').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('mocusmaSidebar')?.classList.remove('open');
        document.getElementById('sidebarBackdrop')?.classList.remove('show');

        const type = btn.getAttribute('data-type');
        const target = btn.getAttribute('data-target');
        const label = btn.querySelector('.nav-label')?.innerText || 'Dashboard';

        const titleEl = document.getElementById('headerPageTitle');
        const crumbEl = document.getElementById('crumbCurrent');
        if (titleEl) titleEl.innerText = label;
        if (crumbEl) crumbEl.innerText = label;

        if (type === 'dashboard') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (type === 'modal' && target) {
            const m = document.getElementById(target);
            if (m) m.style.display = 'flex';
        } else if (type === 'admin-modal' && target) {
            // Create temporary virtual trigger to invoke existing modal loaders cleanly
            const temp = document.createElement('div');
            temp.className = 'admin-subcard';
            temp.setAttribute('data-admin-tool', target);
            document.body.appendChild(temp);
            temp.click();
            temp.remove();
        } else if (type === 'dedicated-modal' && target) {
            const temp = document.createElement('div');
            temp.className = 'role-dash-card';
            temp.setAttribute('data-action', 'open-dedicated');
            temp.setAttribute('data-target', target);
            document.body.appendChild(temp);
            temp.click();
            temp.remove();
        } else if (type === 'profile') {
            document.getElementById('btnOpenProfile')?.click();
        } else if (type === 'notices') {
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Official Announcements'; }
            { const _el = document.getElementById('infoModal'); if (_el) _el.style.display = 'flex'; }
            const data = await (await fetch('/api/announcements')).json();
            { const _el = document.getElementById('infoModalContent'); if (_el) _el.innerHTML = data.length ? data.map(n => `<div class="user-row"><strong style="color:var(--emerald); }">${n.title}</strong><p style="margin-top:4px; color:var(--text-muted);">${n.content}</p></div>`).join('') : '<p style="color:var(--text-muted);">No announcements yet.</p>';
        } else if (type === 'academics') {
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Academics & Learning Resources'; }
            { const _el = document.getElementById('infoModal'); if (_el) _el.style.display = 'flex'; }
            const data = await (await fetch('/api/academics')).json();
            { const _el = document.getElementById('infoModalContent'); if (_el) _el.innerHTML = data.length ? data.map(a => `<div class="user-row"><strong style="color:var(--emerald); }">[${a.course_code}] ${a.title}</strong><br><a href="${a.resource_url}" target="_blank" style="color:var(--emerald); text-decoration:underline;">Open Resource ↗</a></div>`).join('') : '<p style="color:var(--text-muted);">No resources uploaded yet.</p>';
        } else if (type === 'events') {
            const token = localStorage.getItem('mocusma_token');
            const role = localStorage.getItem('mocusma_role');
            const isLeader = ['Super Admin', 'President', 'General Secretary', 'Minister'].includes(role);
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Club Activities & Events'; }
            { const _el = document.getElementById('infoModal'); if (_el) _el.style.display = 'flex'; }
            const data = await (await fetch('/api/events', { headers: token ? { 'Authorization': 'Bearer ' + token } : {} })).json();
            document.getElementById('infoModalContent').innerHTML = data.length ? data.map(ev => `
                <div class="user-row">
                    <strong style="color:var(--emerald);">${ev.title}</strong><br>
                    <small style="color:var(--text-muted);">📅 ${ev.event_date} | 📍 ${ev.location} | 👥 ${ev.rsvp_count || 0} Attending</small>
                    <p style="margin-top:6px;">${ev.description}</p>
                    <div style="display:flex; gap:8px; margin-top:8px;">
                        <button class="${ev.user_rsvped ? 'btn-outline' : 'btn'} rsvp-event-btn" data-id="${ev.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">${ev.user_rsvped ? '✅ Attending' : '✋ RSVP / Attend'}</button>
                        ${isLeader ? `<button class="btn-outline view-attendees-btn" data-id="${ev.id}" data-title="${ev.title}" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">📋 Attendees (${ev.rsvp_count || 0})</button>` : ''}
                    </div>
                </div>
            `).join('') : '<p style="color:var(--text-muted);">No events scheduled yet.</p>';
        } else if (type === 'finance') {
            const token = localStorage.getItem('mocusma_token');
            { const _el = document.getElementById('infoModalTitle'); if (_el) _el.innerText = 'Financial Balance & Ledger'; }
            { const _el = document.getElementById('infoModal'); if (_el) _el.style.display = 'flex'; }
            const res = await fetch('/api/finance', { headers: { 'Authorization': 'Bearer ' + token } });
            const data = await res.json();
            if (!res.ok) { { const _el = document.getElementById('infoModalContent'); if (_el) _el.innerHTML = `<p style="color:#ef4444; }">${data.error}</p>`; return; }
            document.getElementById('infoModalContent').innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px; margin-bottom:14px;">
                    <div style="background:var(--bg-main); border:1px solid var(--border-color); border-radius:10px; padding:10px;"><small style="color:var(--text-muted); font-size:0.72rem;">INCOME</small><div style="color:#10b981; font-weight:700; font-size:0.9rem;">TZS ${Number(data.summary.totalIncome).toLocaleString()}</div></div>
                    <div style="background:var(--bg-main); border:1px solid var(--border-color); border-radius:10px; padding:10px;"><small style="color:var(--text-muted); font-size:0.72rem;">EXPENSES</small><div style="color:#f59e0b; font-weight:700; font-size:0.9rem;">TZS ${Number(data.summary.totalExpense).toLocaleString()}</div></div>
                    <div style="background:var(--dark-green); border:1px solid #10b981; border-radius:10px; padding:10px; color:#fff;"><small style="color:#d1fae5; font-size:0.72rem;">BALANCE</small><div style="font-weight:700; font-size:0.9rem;">TZS ${Number(data.summary.netBalance).toLocaleString()}</div></div>
                </div>
                ${data.records.map(f => `<div class="user-row"><strong style="color:${f.type === 'Income' ? '#10b981' : '#f59e0b'};">${f.type}: TZS ${Number(f.amount).toLocaleString()}</strong><p style="margin-top:4px; color:var(--text-muted);">${f.description} (${f.transaction_code})</p></div>`).join('')}
            `;
        }
    });

    function syncWorkspace() {
        renderDynamicSidebar();
        renderRoleStatsMatrix();
    }

    setTimeout(syncWorkspace, 120);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(syncWorkspace, 500));
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnLogout') setTimeout(syncWorkspace, 80);
    });
})();

// =========================================================================
// IQ200 PUBLIC & VISITORS SHOWCASE CONTROLLER
// =========================================================================
(function initPublicShowcase() {
    async function syncPublicOrAuthView() {
        const token = localStorage.getItem('mocusma_token');
        const showcase = document.getElementById('publicVisitorShowcase');
        const sidebar = document.getElementById('mocusmaSidebar');
        const matrixSec = document.getElementById('roleMatrixSection');

        if (!showcase) return;

        if (token) {
            // Authenticated User Mode: Show Sidebar & Role Statistics Matrix
            showcase.style.display = 'none';
            if (sidebar) sidebar.style.display = '';
            if (matrixSec) matrixSec.style.display = 'block';
        } else {
            // Public Visitor Mode: Show Full-Width IQ200 Digital Showcase
            showcase.style.display = 'flex';
            if (sidebar) sidebar.style.display = 'none';
            if (matrixSec) matrixSec.style.display = 'none';

            try {
                const res = await fetch('/api/public/overview');
                if (!res.ok) return;
                const data = await res.json();

                const setStat = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
                setStat('pubStatMembers', data.stats.members);
                setStat('pubStatAcademics', data.stats.academics);
                setStat('pubStatEvents', data.stats.events);

                const noticesDiv = document.getElementById('publicLiveNoticesFeed');
                if (noticesDiv) {
                    noticesDiv.innerHTML = data.latestNotices.length ? data.latestNotices.map(n => `
                        <div class="user-row">
                            <strong style="color:var(--emerald); font-size:0.92rem;">${n.title}</strong>
                            <p style="font-size:0.84rem; color:var(--text-muted); margin-top:4px;">${n.content}</p>
                        </div>
                    `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No official announcements posted yet.</p>';
                }

                const eventsDiv = document.getElementById('publicLiveEventsFeed');
                if (eventsDiv) {
                    eventsDiv.innerHTML = data.upcomingEvents.length ? data.upcomingEvents.map(ev => `
                        <div class="user-row">
                            <strong style="color:var(--emerald); font-size:0.92rem;">${ev.title}</strong><br>
                            <small style="color:var(--text-muted);">📅 ${ev.event_date} • 📍 ${ev.location}</small>
                            <p style="font-size:0.84rem; color:var(--text-muted); margin-top:4px;">${ev.description}</p>
                        </div>
                    `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No upcoming events scheduled yet.</p>';
                }
            } catch (e) {}
        }
    }

    document.addEventListener('click', (e) => {
        if (e.target.id === 'heroBtnRegister') {
            { const _el = document.getElementById('registerModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }
        if (e.target.id === 'heroBtnLogin') {
            { const _el = document.getElementById('loginModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }
        if (e.target.id === 'btnLogout') {
            setTimeout(syncPublicOrAuthView, 100);
            return;
        }

        const pillar = e.target.closest('.pub-nav-trigger');
        if (pillar) {
            const act = pillar.getAttribute('data-pub-action');
            if (act === 'register') {
                { const _el = document.getElementById('registerModal'); if (_el) _el.style.display = 'flex'; }
            } else {
                const navBtn = document.querySelector(`.sidebar-link[data-type="${act}"]`);
                if (navBtn) navBtn.click();
            }
        }
    });

    setTimeout(syncPublicOrAuthView, 100);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(syncPublicOrAuthView, 500));
})();

// =========================================================================
// DYNAMIC HERO TRANSITION SLIDER & FLOATING TOP BAR CONTROLLER
// =========================================================================
(function initDynamicPublicHero() {
    let slideTimer = null;
    let slides = [];
    let currentIdx = 0;

    function syncFloatingBarMode() {
        const token = localStorage.getItem('mocusma_token');
        const floatingNav = document.getElementById('floatingPublicNav');
        const internalHeader = document.querySelector('.mocusma-header');
        if (token) {
            if (floatingNav) floatingNav.style.display = 'none';
            if (internalHeader) internalHeader.style.display = 'flex';
        } else {
            if (floatingNav) floatingNav.style.display = 'block';
            if (internalHeader) internalHeader.style.display = 'none';
        }
    }

    function showSlide(index) {
        if (!slides.length) return;
        currentIdx = index % slides.length;
        const item = slides[currentIdx];
        const imgEl = document.getElementById('heroSlideImg');
        const titleEl = document.getElementById('heroSlideTitle');
        const capEl = document.getElementById('heroSlideCaption');
        const dotsEl = document.getElementById('heroSlideDots');

        if (imgEl) {
            imgEl.style.opacity = '0.25';
            imgEl.style.transform = 'scale(1.04)';
            setTimeout(() => {
                imgEl.src = item.image_url;
                imgEl.style.opacity = '1';
                imgEl.style.transform = 'scale(1)';
            }, 220);
        }
        if (titleEl) titleEl.innerText = item.title;
        if (capEl) capEl.innerText = item.caption || 'MoCUSMA Campus Digital Life';
        if (dotsEl) {
            dotsEl.innerHTML = slides.map((_, i) => `<span class="slide-dot ${i === currentIdx ? 'active' : ''}"></span>`).join('');
        }
    }

    async function startHeroSlider() {
        try {
            const res = await fetch('/api/gallery');
            const data = await res.json();
            if (Array.isArray(data) && data.length > 0) {
                slides = data;
                showSlide(0);
                if (slideTimer) clearInterval(slideTimer);
                if (slides.length > 1) {
                    slideTimer = setInterval(() => showSlide(currentIdx + 1), 5000);
                }
            }
        } catch (e) {}
    }

    document.addEventListener('click', (e) => {
        if (e.target.id === 'navBtnMemberLogin' || e.target.id === 'navBtnAdminLogin') {
            { const _el = document.getElementById('loginModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }
        if (e.target.id === 'pubThemeToggle') {
            document.getElementById('btnThemeToggle')?.click();
            return;
        }
        if (e.target.id === 'btnLogout') {
            setTimeout(syncFloatingBarMode, 100);
            return;
        }
        const trig = e.target.closest('.pub-nav-trigger');
        if (trig && trig.getAttribute('data-pub-action') === 'login') {
            { const _el = document.getElementById('loginModal'); if (_el) _el.style.display = 'flex'; }
        }
    });

    setTimeout(() => {
        syncFloatingBarMode();
        startHeroSlider();
    }, 120);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(syncFloatingBarMode, 500));
})();

// Elastic Sticky Header Scroll Compression Controller
(function initElasticScrollHeader() {
    window.addEventListener('scroll', () => {
        const nav = document.getElementById('floatingPublicNav');
        if (!nav || nav.style.display === 'none') return;
        if (window.scrollY > 36) {
            nav.classList.add('scrolled');
        } else {
            nav.classList.remove('scrolled');
        }
    }, { passive: true });
})();

// Enforce Single Topbar Mode (Public vs Authenticated)
(function enforceSingleTopbar() {
    function applyTopbarMode() {
        const token = localStorage.getItem('mocusma_token');
        if (token) {
            document.body.classList.add('is-auth-mode');
            document.body.classList.remove('is-public-mode');
        } else {
            document.body.classList.add('is-public-mode');
            document.body.classList.remove('is-auth-mode');
        }
    }
    applyTopbarMode();
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(applyTopbarMode, 450));
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnLogout') setTimeout(applyTopbarMode, 50);
    });
})();

// =========================================================================
// ABOUT US & DIRA/DHAMIRA/MALENGO 5-SECOND AUTO-TRANSITION CONTROLLER
// =========================================================================
(function initAboutUsSlider() {
    let currentAboutSlide = 0;
    let aboutInterval = null;

    function setAboutSlide(index) {
        currentAboutSlide = index % 2;
        const s0 = document.getElementById('aboutSlide0');
        const s1 = document.getElementById('aboutSlide1');
        const b0 = document.getElementById('btnAboutSlide0');
        const b1 = document.getElementById('btnAboutSlide1');

        if (!s0 || !s1) return;

        if (currentAboutSlide === 0) {
            s0.style.display = 'block';
            s1.style.display = 'none';
            b0?.classList.add('active');
            b1?.classList.remove('active');
        } else {
            s0.style.display = 'none';
            s1.style.display = 'block';
            b0?.classList.remove('active');
            b1?.classList.add('active');
        }
    }

    function restartAboutTimer() {
        if (aboutInterval) clearInterval(aboutInterval);
        aboutInterval = setInterval(() => {
            setAboutSlide(currentAboutSlide + 1);
        }, 5000);
    }

    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnAboutSlide0') {
            setAboutSlide(0);
            restartAboutTimer();
        } else if (e.target.id === 'btnAboutSlide1') {
            setAboutSlide(1);
            restartAboutTimer();
        } else if (e.target.id === 'btnAboutNext') {
            setAboutSlide(currentAboutSlide + 1);
            restartAboutTimer();
        }
    });

    setTimeout(() => {
        setAboutSlide(0);
        restartAboutTimer();
    }, 200);
})();

// =========================================================================
// PROFESSIONAL RIGHT-TO-LEFT SLIDE CAROUSEL & PAGINATION CONTROLLER
// =========================================================================
(function initProRtlCarousel() {
    let idx = 0;
    let timer = null;

    function goToSlide(targetIdx) {
        idx = (targetIdx + 2) % 2;
        const track = document.getElementById('aboutCarouselTrack');
        const b0 = document.getElementById('btnAboutSlide0');
        const b1 = document.getElementById('btnAboutSlide1');
        const p0 = document.getElementById('pagBar0');
        const p1 = document.getElementById('pagBar1');
        const counter = document.getElementById('aboutPageCounter');

        if (track) {
            track.style.transform = `translateX(-${idx * 50}%)`;
        }

        b0?.classList.toggle('active', idx === 0);
        b1?.classList.toggle('active', idx === 1);
        p0?.classList.toggle('active', idx === 0);
        p1?.classList.toggle('active', idx === 1);

        if (counter) {
            counter.innerText = `Page ${idx + 1} of 2 • Auto-slide (10s)`;
        }
    }

    function resetTimer() {
        if (timer) clearInterval(timer);
        timer = setInterval(() => goToSlide(idx + 1), 5000);
    }

    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnAboutSlide0' || e.target.id === 'pagBar0') {
            goToSlide(0);
            resetTimer();
        } else if (e.target.id === 'btnAboutSlide1' || e.target.id === 'pagBar1') {
            goToSlide(1);
            resetTimer();
        } else if (e.target.id === 'btnAboutNext') {
            goToSlide(idx + 1);
            resetTimer();
        } else if (e.target.id === 'btnAboutPrev') {
            goToSlide(idx - 1);
            resetTimer();
        }
    });

    setTimeout(() => {
        goToSlide(0);
        resetTimer();
    }, 150);
})();

// =========================================================================
// 4-SLIDE RIGHT-TO-LEFT CAROUSEL & MODERN PAGINATION CONTROLLER
// =========================================================================
(function initFourSlideCarousel() {
    const SLIDE_LABELS = [
        '01 / 04 — Kuhusu MoCUSMA',
        '02 / 04 — Dira (Vision)',
        '03 / 04 — Dhamira (Mission)',
        '04 / 04 — Malengo Makuu'
    ];
    let currentIdx = 0;
    let slideTimer = null;

    function goToFourSlide(target) {
        currentIdx = (target + 4) % 4;
        const track = document.getElementById('aboutCarouselTrack');
        const indicator = document.getElementById('aboutSlideTitleIndicator');

        if (track) {
            track.style.transform = `translateX(-${currentIdx * 25}%)`;
        }
        if (indicator) {
            indicator.innerText = SLIDE_LABELS[currentIdx];
        }

        document.querySelectorAll('.about-tab-btn').forEach(btn => {
            btn.classList.toggle('active', parseInt(btn.getAttribute('data-slide-idx'), 10) === currentIdx);
        });
        document.querySelectorAll('.m-pag-dot').forEach(dot => {
            dot.classList.toggle('active', parseInt(dot.getAttribute('data-slide-idx'), 10) === currentIdx);
        });
    }

    function restartFourTimer() {
        if (slideTimer) clearInterval(slideTimer);
        slideTimer = setInterval(() => goToFourSlide(currentIdx + 1), 10000);
    }

    document.addEventListener('click', (e) => {
        const slideBtn = e.target.closest('[data-slide-idx]');
        if (slideBtn) {
            const idx = parseInt(slideBtn.getAttribute('data-slide-idx'), 10);
            goToFourSlide(idx);
            restartFourTimer();
            return;
        }
        if (e.target.id === 'btnAboutNext') {
            goToFourSlide(currentIdx + 1);
            restartFourTimer();
        } else if (e.target.id === 'btnAboutPrev') {
            goToFourSlide(currentIdx - 1);
            restartFourTimer();
        }
    });

    setTimeout(() => {
        goToFourSlide(0);
        restartFourTimer();
    }, 150);
})();

// Sync Bottom Underlined Pagination Links
document.addEventListener('DOMContentLoaded', () => {
    const track = document.getElementById('aboutCarouselTrack');
    if (!track) return;
    const observer = new MutationObserver(() => {
        const match = track.style.transform.match(/-(\d+)%/);
        const activeIdx = match ? Math.round(parseInt(match[1], 10) / 25) : 0;
        document.querySelectorAll('.underline-pag-link').forEach(link => {
            link.classList.toggle('active', parseInt(link.getAttribute('data-slide-idx'), 10) === activeIdx);
        });
    });
    observer.observe(track, { attributes: true, attributeFilter: ['style'] });
});

// =========================================================================
// SERVICES 5-SLIDE RIGHT-TO-LEFT CAROUSEL CONTROLLER
// =========================================================================
(function initServicesCarousel() {
    let srvIdx = 0;
    let srvTimer = null;

    function goToServiceSlide(target) {
        srvIdx = (target + 5) % 5;
        const track = document.getElementById('servicesCarouselTrack');
        if (track) {
            track.style.transform = `translateX(-${srvIdx * 20}%)`;
        }
        document.querySelectorAll('.srv-underline-link').forEach(link => {
            link.classList.toggle('active', parseInt(link.getAttribute('data-srv-idx'), 10) === srvIdx);
        });
    }

    function restartSrvTimer() {
        if (srvTimer) clearInterval(srvTimer);
        srvTimer = setInterval(() => goToServiceSlide(srvIdx + 1), 10000);
    }

    document.addEventListener('click', (e) => {
        const srvBtn = e.target.closest('[data-srv-idx]');
        if (srvBtn) {
            goToServiceSlide(parseInt(srvBtn.getAttribute('data-srv-idx'), 10));
            restartSrvTimer();
            return;
        }
        if (e.target.id === 'btnSrvNext') {
            goToServiceSlide(srvIdx + 1);
            restartSrvTimer();
        } else if (e.target.id === 'btnSrvPrev') {
            goToServiceSlide(srvIdx - 1);
            restartSrvTimer();
        }
    });

    setTimeout(() => {
        goToServiceSlide(0);
        restartSrvTimer();
    }, 250);
})();


// =========================================================================
// UNIFIED SINGLE TOPBAR CONTROLLER (PUBLIC & LOGGED-IN MODES)
// =========================================================================
(function initUnifiedSingleTopbar() {
    function syncUnifiedTopbar() {
        const token = localStorage.getItem('mocusma_token');
        const name = localStorage.getItem('mocusma_name');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('floatingPublicNav');
        const authGroup = document.querySelector('.nav-auth-group');
        const centerLinks = document.querySelector('.nav-center-links');

        if (!nav || !authGroup) return;
        nav.style.display = 'block';

        if (token && name) {
            if (centerLinks) centerLinks.style.display = 'none';
            authGroup.innerHTML = `
                <button type="button" id="btnToggleSidebar" class="header-icon-btn mobile-menu-btn" title="Open Menu">☰</button>
                <span style="font-size:0.82rem; font-weight:700; color:#a7f3d0; padding:0 6px;">${name} (${role})</span>
                <button type="button" id="btnOpenProfile" class="btn-outline" style="min-height:36px; padding:5px 12px; font-size:0.8rem; border-color:var(--emerald); color:#fff;">🪪 Profile</button>
                <button type="button" id="btnLogout" class="btn" style="min-height:36px; padding:5px 12px; font-size:0.8rem; background:#ef4444; color:#fff;">Logout</button>
            `;
        } else {
            if (centerLinks) centerLinks.style.display = '';
            authGroup.innerHTML = `
                <button type="button" id="navBtnMemberLogin" class="btn-outline" style="min-height:38px; padding:6px 14px; border-color:rgba(255,255,255,0.28); color:#fff;">👤 Member Login</button>
                <button type="button" id="navBtnAdminLogin" class="btn" style="min-height:38px; padding:6px 14px;">🔐 Admin Login</button>
            `;
        }
    }

    // Override old show/hide rules so #floatingPublicNav is always the sole topbar
    const styleOverride = document.createElement('style');
    styleOverride.innerHTML = `
        body.is-auth-mode #floatingPublicNav { display: block !important; }
        .mocusma-header { display: none !important; }
    `;
    document.head.appendChild(styleOverride);

    setTimeout(syncUnifiedTopbar, 100);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(syncUnifiedTopbar, 480));
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnLogout') setTimeout(syncUnifiedTopbar, 80);
    });
})();


// =========================================================================
// BILINGUAL LANGUAGE SWITCHER (ENGLISH <-> KISWAHILI)
// =========================================================================
(function initLanguageSwitcher() {
    const DICT = {
        en: {
            btnLabel: '🌐 English ⇄ SW',
            heroSub: 'Your central hub for information, communication, and digital services at MoCUSMA.',
            exploreBtn: '→ Explore Services',
            joinBtn: '▶ Join MoCUSMA',
            memberLogin: '👤 Member Login',
            adminLogin: '🔐 Admin Login',
            latestNews: '📢 Latest News',
            quickLinks: '🔗 Quick Links',
            activeMembers: 'Active Members',
            eventsConducted: 'Events Conducted',
            satisfaction: 'Member Satisfaction',
            uptime: 'System Uptime',
            aboutTitle: 'About <span class="text-emerald">MoCUSMA Digital Platform</span>',
            aboutStmt: 'MoCUSMA Digital Platform is a unified digital ecosystem designed as a one-stop hub for services, communication, member management, academics, student welfare, leadership operations, and financial accountability.'
        },
        sw: {
            btnLabel: '🌐 Kiswahili ⇄ EN',
            heroSub: 'Kituo chako kikuu cha taarifa, mawasiliano, na huduma za kidijitali ndani ya MoCUSMA.',
            exploreBtn: '→ Explore Services',
            joinBtn: '▶ Join MoCUSMA',
            memberLogin: '👤 Member Login',
            adminLogin: '🔐 Admin Login',
            latestNews: '📢 Latest News',
            quickLinks: '🔗 Quick Links',
            activeMembers: 'Wanachama Hai',
            eventsConducted: 'Matukio Yaliyofanyika',
            satisfaction: 'Member Satisfaction',
            uptime: 'System Uptime',
            aboutTitle: 'Kuhusu <span class="text-emerald">MoCUSMA Digital Platform</span>',
            aboutStmt: 'MoCUSMA Digital Platform ni mfumo wa kidigitali unaopendekezwa kuwa kituo kimoja cha huduma, mawasiliano, usimamizi wa wanachama, taaluma, ustawi wa wanafunzi, shughuli za uongozi na uwajibikaji wa fedha za MoCUSMA.'
        }
    };

    function applyLanguage(lang) {
        const t = DICT[lang] || DICT.en;
        localStorage.setItem('mocusma_lang', lang);

        const langBtn = document.getElementById('btnLangToggle');
        if (langBtn) langBtn.innerText = t.btnLabel;

        const heroSub = document.querySelector('.ng-hero-sub');
        if (heroSub) heroSub.innerText = t.heroSub;

        const exploreLink = document.querySelector('#pubHeroAnchor a[href="#pubServicesAnchor"]');
        if (exploreLink) exploreLink.innerText = t.exploreBtn;

        const joinBtn = document.getElementById('heroBtnRegister');
        if (joinBtn) joinBtn.innerText = t.joinBtn;

        const memBtn = document.getElementById('navBtnMemberLogin');
        if (memBtn) memBtn.innerText = t.memberLogin;

        const admBtn = document.getElementById('navBtnAdminLogin');
        if (admBtn) admBtn.innerText = t.adminLogin;

        const aboutTitle = document.querySelector('#pubAboutAnchor .about-title');
        if (aboutTitle) aboutTitle.innerHTML = t.aboutTitle;

        const aboutStmt = document.querySelector('#pubAboutAnchor .about-statement');
        if (aboutStmt) aboutStmt.innerText = t.aboutStmt;

        const metricLabels = document.querySelectorAll('.ng-metric-item small');
        if (metricLabels.length >= 4) {
            metricLabels[0].innerText = t.activeMembers;
            metricLabels[1].innerText = t.eventsConducted;
            metricLabels[2].innerText = t.satisfaction;
            metricLabels[3].innerText = t.uptime;
        }
    }

    document.addEventListener('click', (e) => {
        if (e.target.closest('#btnLangToggle')) {
            const current = localStorage.getItem('mocusma_lang') || 'en';
            const next = current === 'en' ? 'sw' : 'en';
            applyLanguage(next);
        }
    });

    setTimeout(() => {
        const savedLang = localStorage.getItem('mocusma_lang') || 'en';
        applyLanguage(savedLang);
    }, 180);
})();



// =========================================================================
// DIRECT THEME TOGGLE & MEMBER PROFILE / DIGITAL ID HANDLER
// =========================================================================
(function initDirectThemeAndProfile() {
    function applySavedTheme() {
        const saved = localStorage.getItem('mocusma_theme') || 'dark';
        document.documentElement.setAttribute('data-theme', saved);
        const pubBtn = document.getElementById('pubThemeToggle');
        if (pubBtn) pubBtn.innerText = saved === 'dark' ? '☀️ Light Mode' : '🌙 Dark Mode';
    }

    async function openProfileAndDigitalId() {
        const token = localStorage.getItem('mocusma_token');
        if (!token) {
            const loginModal = document.getElementById('loginModal');
            if (loginModal) loginModal.style.display = 'flex';
            return;
        }

        const profileModal = document.getElementById('profileModal');
        if (profileModal) profileModal.style.display = 'flex';

        const idCard = document.getElementById('digitalIdCard');
        const wList = document.getElementById('myWelfareList');
        const headers = { 'Authorization': 'Bearer ' + token };

        try {
            const [meRes, wRes] = await Promise.all([
                fetch('/api/me', { headers }),
                fetch('/api/welfare/my-requests', { headers })
            ]);
            const [me, myWelfare] = await Promise.all([meRes.json(), wRes.json()]);

            if (meRes.ok && idCard) {
                idCard.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                        <span style="font-size:0.75rem; letter-spacing:1px; color:#10b981; font-weight:700;">MoCUSMA DIGITAL ID</span>
                        <span style="background:#10b981; color:#000; padding:2px 8px; border-radius:99px; font-size:0.75rem; font-weight:700;">${me.status}</span>
                    </div>
                    <h3 style="font-size:1.25rem; margin-bottom:4px; color:#ffffff;">${me.full_name}</h3>
                    <p style="font-size:0.9rem; color:#d1fae5; margin-bottom:8px;">ID: <strong>${me.membership_number}</strong> • Role: <strong>${me.role}</strong></p>
                    <p style="font-size:0.8rem; color:#cbd5e1;">Program: ${me.program} ${me.year_of_study > 0 ? '(Year ' + me.year_of_study + ')' : ''}</p>
                `;
            }

            if (wRes.ok && wList) {
                wList.innerHTML = Array.isArray(myWelfare) && myWelfare.length ? myWelfare.map(w => `
                    <div class="user-row">
                        <strong>${w.tracking_code} — ${w.category}</strong> (${w.status})
                        <p style="font-size:0.85rem; color:var(--text-muted); margin-top:4px;">${w.description}</p>
                    </div>
                `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No welfare requests submitted yet.</p>';
            }
        } catch (err) {
            if (idCard) idCard.innerHTML = '<p style="color:#ef4444;">Unable to load profile details.</p>';
        }
    }

    document.addEventListener('click', (e) => {
        // Direct Theme Switcher
        if (e.target.closest('#pubThemeToggle') || e.target.closest('#btnThemeToggle')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const current = document.documentElement.getAttribute('data-theme') || 'dark';
            const next = current === 'dark' ? 'light' : 'dark';
            document.documentElement.setAttribute('data-theme', next);
            localStorage.setItem('mocusma_theme', next);
            const pubBtn = document.getElementById('pubThemeToggle');
            if (pubBtn) pubBtn.innerText = next === 'dark' ? '☀️ Light Mode' : '🌙 Dark Mode';
            return;
        }

        // Direct Profile & Digital ID Opener
        if (e.target.closest('#btnOpenProfile') || e.target.closest('[data-type="profile"]')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            openProfileAndDigitalId();
            return;
        }
    }, true);

    applySavedTheme();
})();

// =========================================================================
// NEWS & EVENTS IMAGE + SHORT VIDEO ATTACHMENT RENDERER & FORM HANDLERS
// =========================================================================
(function initNewsEventsMediaSupport() {
    function buildMediaHtml(item) {
        if (!item || !item.media_url || item.media_type === 'none') return '';
        const url = item.media_url.trim();
        const isVideo = item.media_type === 'video' || /\.(mp4|webm|ogg)(\?.*)?$/i.test(url);

        if (isVideo) {
            return `
                <div class="media-attachment-box">
                    <video class="media-attachment-video" src="${url}" controls playsinline preload="metadata"></video>
                </div>
            `;
        }
        return `
            <div class="media-attachment-box">
                <img class="media-attachment-img" src="${url}" alt="${item.title || 'MoCUSMA Media'}" loading="lazy">
            </div>
        `;
    }

    async function refreshRichPublicFeeds() {
        try {
            const res = await fetch('/api/public/overview');
            if (!res.ok) return;
            const data = await res.json();

            const noticesDiv = document.getElementById('publicLiveNoticesFeed');
            if (noticesDiv && Array.isArray(data.latestNotices)) {
                noticesDiv.innerHTML = data.latestNotices.length ? data.latestNotices.map(n => `
                    <div class="user-row">
                        <strong style="color:var(--emerald); font-size:0.94rem;">${n.title}</strong>
                        ${buildMediaHtml(n)}
                        <p style="font-size:0.84rem; color:var(--text-muted); margin-top:4px;">${n.content}</p>
                    </div>
                `).join('') : '<p style="color:var(--text-muted); font-size:0.85rem;">No official announcements posted yet.</p>';
            }

            const eventsDiv = document.getElementById('publicLiveEventsFeed');
            if (eventsDiv && Array.isArray(data.upcomingEvents)) {
                eventsDiv.innerHTML = data.upcomingEvents.length ? data.upcomingEvents.map(ev => `
                    <div style="margin-bottom:12px;">
                        <strong style="color:#ffffff; font-size:0.9rem;">${ev.title}</strong><br>
                        <small style="color:#a7f3d0;">${ev.event_date} • ${ev.location}</small>
                        ${buildMediaHtml(ev)}
                        <p style="font-size:0.82rem; color:#d1fae5; margin-top:4px;">${ev.description}</p>
                    </div>
                `).join('') : '<p style="color:#a7f3d0; font-size:0.82rem;">No upcoming events scheduled yet.</p>';
            }
        } catch (e) {}
    }

    // Intercept Notice & Event form submissions to include media_url and media_type
    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'dedicatedNoticeForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const msg = document.getElementById('dedNoticeMsg');
            const res = await fetch('/api/announcements', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    title: document.getElementById('dedNoticeTitle').value,
                    content: document.getElementById('dedNoticeContent').value,
                    media_type: document.getElementById('dedNoticeMediaType')?.value || 'none',
                    media_url: document.getElementById('dedNoticeMediaUrl')?.value || ''
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Official notice with media published!' : data.error;
            }
            if (res.ok) {
                e.target.reset();
                refreshRichPublicFeeds();
            }
        } else if (e.target.id === 'dedicatedEventForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const msg = document.getElementById('dedEventMsg');
            const res = await fetch('/api/events', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    title: document.getElementById('dedEventTitle').value,
                    event_date: document.getElementById('dedEventDate').value,
                    location: document.getElementById('dedEventLocation').value,
                    description: document.getElementById('dedEventDesc').value,
                    media_type: document.getElementById('dedEventMediaType')?.value || 'none',
                    media_url: document.getElementById('dedEventMediaUrl')?.value || ''
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Club event with media scheduled!' : data.error;
            }
            if (res.ok) {
                e.target.reset();
                refreshRichPublicFeeds();
            }
        }
    }, true);

    // Also render media when opening Notices or Events modal from Sidebar or Public Links
    document.addEventListener('click', async (e) => {
        const trigger = e.target.closest('[data-type="notices"], [data-pub-action="notices"]');
        if (trigger) {
            setTimeout(async () => {
                const data = await (await fetch('/api/announcements')).json();
                const content = document.getElementById('infoModalContent');
                if (content && Array.isArray(data)) {
                    content.innerHTML = data.length ? data.map(n => `
                        <div class="user-row">
                            <strong style="color:var(--emerald);">${n.title}</strong>
                            ${buildMediaHtml(n)}
                            <p style="margin-top:6px; color:var(--text-muted);">${n.content}</p>
                        </div>
                    `).join('') : '<p style="color:var(--text-muted);">No announcements yet.</p>';
                }
            }, 80);
        }

        const evTrigger = e.target.closest('[data-type="events"], [data-pub-action="events"]');
        if (evTrigger) {
            setTimeout(async () => {
                const token = localStorage.getItem('mocusma_token');
                const role = localStorage.getItem('mocusma_role');
                const isLeader = ['Super Admin', 'President', 'General Secretary', 'Minister'].includes(role);
                const data = await (await fetch('/api/events', { headers: token ? { 'Authorization': 'Bearer ' + token } : {} })).json();
                const content = document.getElementById('infoModalContent');
                if (content && Array.isArray(data)) {
                    content.innerHTML = data.length ? data.map(ev => `
                        <div class="user-row">
                            <strong style="color:var(--emerald);">${ev.title}</strong><br>
                            <small style="color:var(--text-muted);">${ev.event_date} | ${ev.location} | ${ev.rsvp_count || 0} Attending</small>
                            ${buildMediaHtml(ev)}
                            <p style="margin-top:6px;">${ev.description}</p>
                            <div style="display:flex; gap:8px; margin-top:8px;">
                                <button class="${ev.user_rsvped ? 'btn-outline' : 'btn'} rsvp-event-btn" data-id="${ev.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">${ev.user_rsvped ? 'Attending (Cancel)' : 'RSVP / Attend'}</button>
                                ${isLeader ? `<button class="btn-outline view-attendees-btn" data-id="${ev.id}" data-title="${ev.title}" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">Attendees (${ev.rsvp_count || 0})</button>` : ''}
                            </div>
                        </div>
                    `).join('') : '<p style="color:var(--text-muted);">No events scheduled yet.</p>';
                }
            }, 80);
        }
    });

    setTimeout(refreshRichPublicFeeds, 300);
})();

// =========================================================================
// RESPONSIVE NEWS & ANNOUNCEMENTS CONTROLLER (CATEGORIES, FEATURED, DETAIL)
// =========================================================================
(function initResponsiveNewsroom() {
    let allArticles = [];
    let activeCategory = 'All';
    let featuredList = [];
    let featIdx = 0;
    let featTimer = null;
    let touchStartX = 0;

    function formatDate(dateStr) {
        if (!dateStr) return 'Recent';
        return new Date(dateStr).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    }

    function renderMediaElement(item, isDetail = false) {
        const url = (item.media_url || '').trim();
        if (!url || item.media_type === 'none') {
            return `<img src="/images/mocusma-logo.png" alt="${item.title}" loading="lazy" style="object-fit:contain; padding:24px; background:#071f17;">`;
        }
        const isVideo = item.media_type === 'video' || /\.(mp4|webm|ogg)(\?.*)?$/i.test(url);
        if (isVideo) {
            return `
                <video src="${url}" controls ${isDetail ? '' : 'muted'} playsinline preload="metadata" aria-label="${item.title}"></video>
                ${isDetail ? '' : '<span class="video-play-badge">▶ Video</span>'}
            `;
        }
        return `<img src="${url}" alt="${item.title}" loading="lazy">`;
    }

    function updateCategoryCounts() {
        const cats = ['General', 'Academic', 'Welfare', 'Events'];
        const setEl = (id, count) => { const el = document.getElementById(id); if (el) el.innerText = `${count} ${count === 1 ? 'Article' : 'Articles'}`; };
        setEl('catCountAll', allArticles.length);
        cats.forEach(c => {
            const count = allArticles.filter(a => (a.category || 'General').toLowerCase() === c.toLowerCase()).length;
            setEl(`catCount${c}`, count);
        });
    }

    function goToFeaturedSlide(target) {
        if (!featuredList.length) return;
        featIdx = (target + featuredList.length) % featuredList.length;
        const track = document.getElementById('featuredNewsTrack');
        if (track) track.style.transform = `translateX(-${featIdx * 100}%)`;
        document.querySelectorAll('.feat-dot').forEach((dot, i) => dot.classList.toggle('active', i === featIdx));
    }

    function restartFeaturedTimer() {
        if (featTimer) clearInterval(featTimer);
        if (featuredList.length > 1) {
            featTimer = setInterval(() => goToFeaturedSlide(featIdx + 1), 8000);
        }
    }

    function renderFeaturedCarousel() {
        const wrapper = document.getElementById('featuredNewsWrapper');
        const track = document.getElementById('featuredNewsTrack');
        const dots = document.getElementById('featuredNewsDots');
        if (!wrapper || !track || !dots) return;

        const filtered = activeCategory === 'All'
            ? allArticles
            : allArticles.filter(a => (a.category || 'General').toLowerCase() === activeCategory.toLowerCase());

        featuredList = filtered.filter(a => a.is_featured);
        if (featuredList.length === 0) featuredList = filtered.slice(0, 3);

        if (featuredList.length === 0) {
            wrapper.style.display = 'none';
            return;
        }

        wrapper.style.display = 'block';
        featIdx = 0;
        track.style.transform = 'translateX(0%)';

        track.innerHTML = featuredList.map(item => `
            <div class="featured-slide">
                <div class="feat-media-box">
                    ${renderMediaElement(item, false)}
                </div>
                <div class="feat-content-box">
                    <div class="feat-meta-row">
                        <span class="feat-cat-pill">${item.category || 'General'}</span>
                        <span class="feat-date">${formatDate(item.created_at)}</span>
                    </div>
                    <h3 class="feat-headline">${item.title}</h3>
                    <p class="feat-desc">${item.content}</p>
                    <div>
                        <button type="button" class="btn open-news-detail-btn" data-news-id="${item.id}" style="min-height:42px; padding:8px 20px;">Read More →</button>
                    </div>
                </div>
            </div>
        `).join('');

        dots.innerHTML = featuredList.map((_, i) => `<button type="button" class="feat-dot ${i === 0 ? 'active' : ''}" data-feat-idx="${i}" aria-label="Slide ${i + 1}"></button>`).join('');
        restartFeaturedTimer();
    }

    function renderLatestGrid() {
        const grid = document.getElementById('latestNewsGrid');
        const heading = document.getElementById('latestNewsHeading');
        const countLabel = document.getElementById('latestNewsCountLabel');
        if (!grid) return;

        const filtered = activeCategory === 'All'
            ? allArticles
            : allArticles.filter(a => (a.category || 'General').toLowerCase() === activeCategory.toLowerCase());

        if (heading) heading.innerText = activeCategory === 'All' ? 'Latest News & Announcements' : `${activeCategory} News & Announcements`;
        if (countLabel) countLabel.innerText = `Showing ${filtered.length} ${filtered.length === 1 ? 'item' : 'items'}`;

        if (filtered.length === 0) {
            grid.innerHTML = `<div class="ng-panel" style="grid-column: 1 / -1; text-align:center; padding:28px;"><p style="color:var(--text-muted);">No news or announcements published in this category yet.</p></div>`;
            return;
        }

        grid.innerHTML = filtered.map(item => `
            <article class="news-article-card">
                <div class="news-card-media">
                    ${renderMediaElement(item, false)}
                </div>
                <div class="news-card-body">
                    <div class="feat-meta-row">
                        <span class="feat-cat-pill">${item.category || 'General'}</span>
                        <span class="feat-date">${formatDate(item.created_at)}</span>
                    </div>
                    <h4 class="news-card-title">${item.title}</h4>
                    <p class="news-card-excerpt">${item.content}</p>
                    <div class="news-card-footer">
                        <span style="font-size:0.75rem; color:var(--text-muted);">${formatDate(item.created_at)}</span>
                        <button type="button" class="btn-outline open-news-detail-btn" data-news-id="${item.id}" style="min-height:38px; padding:6px 14px; font-size:0.82rem; border-color:var(--emerald); color:var(--emerald);">Explore News →</button>
                    </div>
                </div>
            </article>
        `).join('');
    }

    function openNewsDetail(newsId) {
        const item = allArticles.find(a => String(a.id) === String(newsId));
        if (!item) return;

        const modal = document.getElementById('newsDetailModal');
        const articleEl = document.getElementById('newsDetailArticle');
        if (!modal || !articleEl) return;

        const galleryUrls = (item.gallery_urls || '')
            .split(',')
            .map(u => u.trim())
            .filter(u => u.length > 0);

        const galleryHtml = galleryUrls.length ? `
            <div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border-color);">
                <h4 style="font-size:0.96rem; color:var(--emerald); margin-bottom:10px;">Related Images Gallery</h4>
                <div class="detail-related-gallery">
                    ${galleryUrls.map((gUrl, idx) => `<img src="${gUrl}" alt="Related photo ${idx + 1}" loading="lazy">`).join('')}
                </div>
            </div>
        ` : '';

        articleEl.innerHTML = `
            <div class="feat-meta-row">
                <span class="feat-cat-pill">${item.category || 'General'}</span>
                <span class="feat-date">Published on ${formatDate(item.created_at)}</span>
            </div>
            <h2 class="detail-headline">${item.title}</h2>
            ${(item.media_url && item.media_type !== 'none') ? `<div class="detail-media-stage">${renderMediaElement(item, true)}</div>` : ''}
            <div class="detail-body-text">${item.content}</div>
            ${galleryHtml}
        `;

        modal.style.display = 'flex';
    }

    async function loadNewsroomData() {
        try {
            const res = await fetch('/api/announcements');
            const data = await res.json();
            allArticles = Array.isArray(data) ? data : [];
            updateCategoryCounts();
            renderFeaturedCarousel();
            renderLatestGrid();
        } catch (e) {}
    }

    // Touch Swipe Gestures for Mobile Featured News Carousel
    const viewport = document.getElementById('featuredNewsViewport');
    if (viewport) {
        viewport.addEventListener('touchstart', (e) => {
            touchStartX = e.changedTouches[0].screenX;
        }, { passive: true });
        viewport.addEventListener('touchend', (e) => {
            const diff = touchStartX - e.changedTouches[0].screenX;
            if (Math.abs(diff) > 45) {
                goToFeaturedSlide(diff > 0 ? featIdx + 1 : featIdx - 1);
                restartFeaturedTimer();
            }
        }, { passive: true });
    }

    document.addEventListener('click', (e) => {
        const catBtn = e.target.closest('.news-cat-card');
        if (catBtn) {
            activeCategory = catBtn.getAttribute('data-news-cat') || 'All';
            document.querySelectorAll('.news-cat-card').forEach(b => b.classList.toggle('active', b === catBtn));
            renderFeaturedCarousel();
            renderLatestGrid();
            return;
        }

        if (e.target.id === 'btnFeatNext') { goToFeaturedSlide(featIdx + 1); restartFeaturedTimer(); return; }
        if (e.target.id === 'btnFeatPrev') { goToFeaturedSlide(featIdx - 1); restartFeaturedTimer(); return; }

        const dotBtn = e.target.closest('.feat-dot');
        if (dotBtn) {
            goToFeaturedSlide(parseInt(dotBtn.getAttribute('data-feat-idx'), 10));
            restartFeaturedTimer();
            return;
        }

        const detailBtn = e.target.closest('.open-news-detail-btn');
        if (detailBtn) {
            openNewsDetail(detailBtn.getAttribute('data-news-id'));
            return;
        }

        if (e.target.id === 'btnBackToNews') {
            const modal = document.getElementById('newsDetailModal');
            if (modal) modal.style.display = 'none';
            document.getElementById('pubNewsAnchor')?.scrollIntoView({ behavior: 'smooth' });
            return;
        }
    });

    // Enhanced Notice Submission with Category, Featured & Related Gallery URLs
    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'dedicatedNoticeForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const msg = document.getElementById('dedNoticeMsg');
            const res = await fetch('/api/announcements', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    title: document.getElementById('dedNoticeTitle').value,
                    category: document.getElementById('dedNoticeCategory')?.value || 'General',
                    is_featured: document.getElementById('dedNoticeFeatured')?.value === 'true',
                    content: document.getElementById('dedNoticeContent').value,
                    media_type: document.getElementById('dedNoticeMediaType')?.value || 'none',
                    media_url: document.getElementById('dedNoticeMediaUrl')?.value || '',
                    gallery_urls: document.getElementById('dedNoticeGalleryUrls')?.value || ''
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'News / Announcement published!' : data.error;
            }
            if (res.ok) {
                e.target.reset();
                loadNewsroomData();
            }
        }
    }, true);

    setTimeout(loadNewsroomData, 180);
})();

// =========================================================================
// RESPONSIVE EVENTS MODULE (CATEGORIES, IMPORTANT SPOTLIGHT, 3/2/1 & DETAIL)
// =========================================================================
(function initResponsiveEventsSection() {
    let allEvents = [];
    let activeEvCategory = 'All';
    let importantList = [];
    let impIdx = 0;
    let impTimer = null;
    let evTouchStartX = 0;

    function renderEventMedia(item, isDetail = false) {
        const url = (item.media_url || '').trim();
        if (!url || item.media_type === 'none') {
            return `<img src="/images/mocusma-logo.png" alt="${item.title}" loading="lazy" style="object-fit:contain; padding:24px; background:#071f17;">`;
        }
        const isVideo = item.media_type === 'video' || /\.(mp4|webm|ogg)(\?.*)?$/i.test(url);
        if (isVideo) {
            return `
                <video src="${url}" controls ${isDetail ? '' : 'muted'} playsinline preload="metadata" aria-label="${item.title}"></video>
                ${isDetail ? '' : '<span class="video-play-badge">▶ Promo Video</span>'}
            `;
        }
        return `<img src="${url}" alt="${item.title}" loading="lazy">`;
    }

    function updateEventCategoryCounts() {
        const setEl = (id, count) => { const el = document.getElementById(id); if (el) el.innerText = `${count} ${count === 1 ? 'Event' : 'Events'}`; };
        setEl('evCatCountAll', allEvents.length);
        setEl('evCatCountMeetings', allEvents.filter(e => (e.category || 'Meetings') === 'Meetings').length);
        setEl('evCatCountSeminars', allEvents.filter(e => e.category === 'Seminars').length);
        setEl('evCatCountTutorials', allEvents.filter(e => e.category === 'Tutorials').length);
        setEl('evCatCountOther', allEvents.filter(e => e.category === 'Other Official Events').length);
    }

    function goToImportantSlide(target) {
        if (!importantList.length) return;
        impIdx = (target + importantList.length) % importantList.length;
        const track = document.getElementById('importantEventsTrack');
        if (track) track.style.transform = `translateX(-${impIdx * 100}%)`;
        document.querySelectorAll('.ev-feat-dot').forEach((dot, i) => dot.classList.toggle('active', i === impIdx));
    }

    function restartImportantTimer() {
        if (impTimer) clearInterval(impTimer);
        if (importantList.length > 1) {
            impTimer = setInterval(() => goToImportantSlide(impIdx + 1), 8000);
        }
    }

    function renderImportantCarousel() {
        const wrapper = document.getElementById('importantEventsWrapper');
        const track = document.getElementById('importantEventsTrack');
        const dots = document.getElementById('importantEventsDots');
        if (!wrapper || !track || !dots) return;

        const filtered = activeEvCategory === 'All'
            ? allEvents
            : allEvents.filter(e => (e.category || 'Meetings') === activeEvCategory);

        importantList = filtered.filter(e => e.is_important);
        if (importantList.length === 0) importantList = filtered.slice(0, 3);

        if (importantList.length === 0) {
            wrapper.style.display = 'none';
            return;
        }

        wrapper.style.display = 'block';
        impIdx = 0;
        track.style.transform = 'translateX(0%)';

        track.innerHTML = importantList.map(ev => `
            <div class="featured-slide">
                <div class="feat-media-box">
                    ${renderEventMedia(ev, false)}
                </div>
                <div class="feat-content-box">
                    <div class="feat-meta-row">
                        <span class="feat-cat-pill">${ev.category || 'Meetings'}</span>
                        <span class="feat-date">📅 ${ev.event_date} • ⏰ ${ev.event_time || '10:00 AM'}</span>
                    </div>
                    <h3 class="feat-headline">${ev.title}</h3>
                    <div style="font-size:0.84rem; color:var(--emerald-bright); font-weight:600;">📍 ${ev.location}</div>
                    <p class="feat-desc">${ev.description}</p>
                    <div>
                        <button type="button" class="btn open-event-detail-btn" data-event-id="${ev.id}" style="min-height:42px; padding:8px 20px;">Explore Event →</button>
                    </div>
                </div>
            </div>
        `).join('');

        dots.innerHTML = importantList.map((_, i) => `<button type="button" class="feat-dot ev-feat-dot ${i === 0 ? 'active' : ''}" data-ev-feat-idx="${i}" aria-label="Event Slide ${i + 1}"></button>`).join('');
        restartImportantTimer();
    }

    function renderUpcomingEventsGrid() {
        const grid = document.getElementById('upcomingEventsGrid');
        const heading = document.getElementById('upcomingEventsHeading');
        const countLabel = document.getElementById('upcomingEventsCountLabel');
        if (!grid) return;

        const filtered = activeEvCategory === 'All'
            ? allEvents
            : allEvents.filter(e => (e.category || 'Meetings') === activeEvCategory);

        if (heading) heading.innerText = activeEvCategory === 'All' ? 'All Upcoming Events' : `${activeEvCategory} Schedule`;
        if (countLabel) countLabel.innerText = `Showing ${filtered.length} ${filtered.length === 1 ? 'event' : 'events'}`;

        if (filtered.length === 0) {
            grid.innerHTML = `<div class="ng-panel" style="grid-column: 1 / -1; text-align:center; padding:28px;"><p style="color:var(--text-muted);">No events scheduled in this category yet.</p></div>`;
            return;
        }

        grid.innerHTML = filtered.map(ev => `
            <article class="news-article-card">
                <div class="news-card-media">
                    ${renderEventMedia(ev, false)}
                </div>
                <div class="news-card-body">
                    <div class="feat-meta-row">
                        <span class="feat-cat-pill">${ev.category || 'Meetings'}</span>
                        <span class="feat-date">${ev.rsvp_count || 0} Attending</span>
                    </div>
                    <h4 class="news-card-title">${ev.title}</h4>
                    <div style="font-size:0.8rem; color:var(--text-muted); line-height:1.45;">
                        <div>📅 <strong>Date:</strong> ${ev.event_date}</div>
                        <div>⏰ <strong>Time:</strong> ${ev.event_time || '10:00 AM'}</div>
                        <div>📍 <strong>Location:</strong> ${ev.location}</div>
                    </div>
                    <p class="news-card-excerpt">${ev.description}</p>
                    <div class="news-card-footer">
                        <span style="font-size:0.75rem; color:var(--emerald); font-weight:600;">${ev.event_date}</span>
                        <button type="button" class="btn-outline open-event-detail-btn" data-event-id="${ev.id}" style="min-height:38px; padding:6px 14px; font-size:0.82rem; border-color:var(--emerald); color:var(--emerald);">Explore Event →</button>
                    </div>
                </div>
            </article>
        `).join('');
    }

    function openEventDetail(eventId) {
        const ev = allEvents.find(e => String(e.id) === String(eventId));
        if (!ev) return;

        const modal = document.getElementById('eventDetailModal');
        const articleEl = document.getElementById('eventDetailArticle');
        if (!modal || !articleEl) return;

        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const isLeader = ['Super Admin', 'President', 'General Secretary', 'Minister'].includes(role);

        const relatedItems = (ev.gallery_urls || '')
            .split(',')
            .map(u => u.trim())
            .filter(u => u.length > 0);

        const relatedHtml = relatedItems.length ? `
            <div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border-color);">
                <h4 style="font-size:0.96rem; color:var(--emerald); margin-bottom:10px;">Related Event Photos & Videos</h4>
                <div class="detail-related-gallery">
                    ${relatedItems.map((mUrl, idx) => {
                        const isVid = /\.(mp4|webm|ogg)(\?.*)?$/i.test(mUrl);
                        return isVid
                            ? `<video src="${mUrl}" controls playsinline preload="metadata" style="width:100%; border-radius:12px; border:1px solid var(--border-color); background:#000;"></video>`
                            : `<img src="${mUrl}" alt="Event media ${idx + 1}" loading="lazy">`;
                    }).join('')}
                </div>
            </div>
        ` : '';

        articleEl.innerHTML = `
            <div class="feat-meta-row">
                <span class="feat-cat-pill">${ev.category || 'Meetings'}</span>
                <span class="feat-date">${ev.rsvp_count || 0} Members Attending</span>
            </div>
            <h2 class="detail-headline">${ev.title}</h2>
            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap:10px; background:rgba(15,61,46,0.28); border:1px solid rgba(16,185,129,0.3); border-radius:14px; padding:12px 16px; font-size:0.86rem;">
                <div><strong>📅 Date:</strong> ${ev.event_date}</div>
                <div><strong>⏰ Time:</strong> ${ev.event_time || '10:00 AM'}</div>
                <div><strong>📍 Location:</strong> ${ev.location}</div>
            </div>
            ${(ev.media_url && ev.media_type !== 'none') ? `<div class="detail-media-stage">${renderEventMedia(ev, true)}</div>` : ''}
            <div class="detail-body-text">${ev.description}</div>
            <div style="display:flex; flex-wrap:wrap; gap:10px; margin-top:8px;">
                ${token
                    ? `<button type="button" class="${ev.user_rsvped ? 'btn-outline' : 'btn'} rsvp-event-btn" data-id="${ev.id}" style="min-height:42px; padding:8px 18px;">${ev.user_rsvped ? '✅ Attending (Click to Cancel)' : '✋ RSVP / Confirm Attendance'}</button>`
                    : `<button type="button" id="detailLoginToRsvpBtn" class="btn" style="min-height:42px; padding:8px 18px;">Login to RSVP for Event</button>`
                }
                ${isLeader ? `<button type="button" class="btn-outline view-attendees-btn" data-id="${ev.id}" data-title="${ev.title}" style="min-height:42px; padding:8px 16px; border-color:var(--emerald); color:var(--emerald);">📋 View Attendees (${ev.rsvp_count || 0})</button>` : ''}
            </div>
            ${relatedHtml}
        `;

        modal.style.display = 'flex';
    }

    async function loadEventsSectionData() {
        try {
            const token = localStorage.getItem('mocusma_token');
            const res = await fetch('/api/events', { headers: token ? { 'Authorization': 'Bearer ' + token } : {} });
            const data = await res.json();
            allEvents = Array.isArray(data) ? data : [];
            updateEventCategoryCounts();
            renderImportantCarousel();
            renderUpcomingEventsGrid();
        } catch (e) {}
    }

    const evViewport = document.getElementById('importantEventsViewport');
    if (evViewport) {
        evViewport.addEventListener('touchstart', (e) => { evTouchStartX = e.changedTouches[0].screenX; }, { passive: true });
        evViewport.addEventListener('touchend', (e) => {
            const diff = evTouchStartX - e.changedTouches[0].screenX;
            if (Math.abs(diff) > 45) {
                goToImportantSlide(diff > 0 ? impIdx + 1 : impIdx - 1);
                restartImportantTimer();
            }
        }, { passive: true });
    }

    document.addEventListener('click', (e) => {
        const evCatBtn = e.target.closest('.event-cat-card');
        if (evCatBtn) {
            activeEvCategory = evCatBtn.getAttribute('data-event-cat') || 'All';
            document.querySelectorAll('.event-cat-card').forEach(b => b.classList.toggle('active', b === evCatBtn));
            renderImportantCarousel();
            renderUpcomingEventsGrid();
            return;
        }

        if (e.target.id === 'btnEvFeatNext') { goToImportantSlide(impIdx + 1); restartImportantTimer(); return; }
        if (e.target.id === 'btnEvFeatPrev') { goToImportantSlide(impIdx - 1); restartImportantTimer(); return; }

        const evDot = e.target.closest('.ev-feat-dot');
        if (evDot) {
            goToImportantSlide(parseInt(evDot.getAttribute('data-ev-feat-idx'), 10));
            restartImportantTimer();
            return;
        }

        const detailBtn = e.target.closest('.open-event-detail-btn');
        if (detailBtn) {
            openEventDetail(detailBtn.getAttribute('data-event-id'));
            return;
        }

        if (e.target.id === 'detailLoginToRsvpBtn') {
            { const _el = document.getElementById('eventDetailModal'); if (_el) _el.style.display = 'none'; }
            { const _el = document.getElementById('loginModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnBackToEvents') {
            { const _el = document.getElementById('eventDetailModal'); if (_el) _el.style.display = 'none'; }
            document.getElementById('pubEventsAnchor')?.scrollIntoView({ behavior: 'smooth' });
            return;
        }
    });

    // Enhanced Event Scheduler Submission with Category, Time, Prominence & Related Gallery URLs
    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'dedicatedEventForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const msg = document.getElementById('dedEventMsg');
            const res = await fetch('/api/events', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    title: document.getElementById('dedEventTitle').value,
                    category: document.getElementById('dedEventCategory')?.value || 'Meetings',
                    is_important: document.getElementById('dedEventImportant')?.value === 'true',
                    event_date: document.getElementById('dedEventDate').value,
                    event_time: document.getElementById('dedEventTime')?.value || '10:00 AM',
                    location: document.getElementById('dedEventLocation').value,
                    description: document.getElementById('dedEventDesc').value,
                    media_type: document.getElementById('dedEventMediaType')?.value || 'none',
                    media_url: document.getElementById('dedEventMediaUrl')?.value || '',
                    gallery_urls: document.getElementById('dedEventGalleryUrls')?.value || ''
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Club event published!' : data.error;
            }
            if (res.ok) {
                e.target.reset();
                loadEventsSectionData();
            }
        }
    }, true);

    setTimeout(loadEventsSectionData, 220);
})();

// =========================================================================
// SMOOTH FADE CAROUSEL & ZOOM-IN / SLIDE IMAGE LIGHTBOX CONTROLLER
// =========================================================================
(function initSmoothMediaTransitions() {
    let lbImages = [];
    let lbIndex = 0;

    // Trigger smooth fade pulse whenever Featured News slide changes
    const featTrack = document.getElementById('featuredNewsTrack');
    if (featTrack) {
        const observer = new MutationObserver(() => {
            featTrack.classList.remove('smooth-fade-pulse');
            void featTrack.offsetWidth;
            featTrack.classList.add('smooth-fade-pulse');
        });
        observer.observe(featTrack, { attributes: true, attributeFilter: ['style'] });
    }

    function showLightboxImage(index, direction = 'zoom') {
        if (!lbImages.length) return;
        lbIndex = (index + lbImages.length) % lbImages.length;
        const imgEl = document.getElementById('lightboxActiveImg');
        const counterEl = document.getElementById('lightboxCounter');
        const prevBtn = document.getElementById('btnLightboxPrev');
        const nextBtn = document.getElementById('btnLightboxNext');

        if (imgEl) {
            imgEl.classList.remove('slide-next', 'slide-prev');
            void imgEl.offsetWidth;
            imgEl.src = lbImages[lbIndex];
            if (direction === 'next') imgEl.classList.add('slide-next');
            else if (direction === 'prev') imgEl.classList.add('slide-prev');
        }
        if (counterEl) counterEl.innerText = `${lbIndex + 1} / ${lbImages.length}`;
        if (prevBtn) prevBtn.style.display = lbImages.length > 1 ? 'flex' : 'none';
        if (nextBtn) nextBtn.style.display = lbImages.length > 1 ? 'flex' : 'none';
    }

    document.addEventListener('click', (e) => {
        // Open Zoom-in Lightbox when clicking any image inside News Detail or Event Detail
        const clickedImg = e.target.closest('.detail-media-stage img, .detail-related-gallery img');
        if (clickedImg) {
            const container = clickedImg.closest('.news-detail-article');
            const imgs = container ? Array.from(container.querySelectorAll('.detail-media-stage img, .detail-related-gallery img')).map(i => i.src) : [clickedImg.src];
            lbImages = imgs;
            const startIdx = Math.max(0, lbImages.indexOf(clickedImg.src));
            const modal = document.getElementById('mediaLightboxModal');
            if (modal) modal.style.display = 'flex';
            showLightboxImage(startIdx, 'zoom');
            return;
        }

        if (e.target.id === 'btnLightboxNext') {
            showLightboxImage(lbIndex + 1, 'next');
            return;
        }
        if (e.target.id === 'btnLightboxPrev') {
            showLightboxImage(lbIndex - 1, 'prev');
            return;
        }
        if (e.target.id === 'btnCloseLightbox' || e.target.id === 'mediaLightboxModal') {
            const modal = document.getElementById('mediaLightboxModal');
            if (modal) modal.style.display = 'none';
        }
    });
})();

// =========================================================================
// VIEWS & EXPLORE EXPERIENCE CONTROLLER (VIEW COUNTS + RELATED CONTENT)
// =========================================================================
(function initViewsAndExploreExperience() {
    let cachedNews = [];
    let cachedEvents = [];

    async function syncCaches() {
        try {
            const [nRes, eRes] = await Promise.all([
                fetch('/api/announcements'),
                fetch('/api/events')
            ]);
            cachedNews = await nRes.json();
            cachedEvents = await eRes.json();
            injectViewBadgesOnCards();
        } catch (e) {}
    }

    function injectViewBadgesOnCards() {
        // Add live view count badges to News cards
        document.querySelectorAll('#latestNewsGrid .news-article-card').forEach(card => {
            const btn = card.querySelector('.open-news-detail-btn');
            if (!btn) return;
            const id = btn.getAttribute('data-news-id');
            const item = cachedNews.find(n => String(n.id) === String(id));
            const metaRow = card.querySelector('.feat-meta-row');
            if (item && metaRow && !metaRow.querySelector('.view-stat-pill')) {
                const span = document.createElement('span');
                span.className = 'feat-date view-stat-pill';
                span.setAttribute('data-news-view-id', id);
                span.innerText = `• ${item.view_count || 0} Views`;
                metaRow.appendChild(span);
            }
        });

        // Add live view count badges to Event cards
        document.querySelectorAll('#upcomingEventsGrid .news-article-card').forEach(card => {
            const btn = card.querySelector('.open-event-detail-btn');
            if (!btn) return;
            const id = btn.getAttribute('data-event-id');
            const item = cachedEvents.find(ev => String(ev.id) === String(id));
            const metaRow = card.querySelector('.feat-meta-row');
            if (item && metaRow && !metaRow.querySelector('.view-stat-pill')) {
                const span = document.createElement('span');
                span.className = 'feat-date view-stat-pill';
                span.setAttribute('data-event-view-id', id);
                span.innerText = `• ${item.view_count || 0} Views`;
                metaRow.appendChild(span);
            }
        });
    }

    async function recordNewsViewAndShowRelated(newsId) {
        try {
            const res = await fetch(`/api/announcements/${newsId}/view`, { method: 'POST' });
            if (res.ok) {
                const updated = await res.json();
                const target = cachedNews.find(n => String(n.id) === String(newsId));
                if (target) target.view_count = updated.view_count;
                document.querySelectorAll(`[data-news-view-id="${newsId}"]`).forEach(el => {
                    el.innerText = `• ${updated.view_count} Views`;
                });
            }
        } catch (e) {}

        // Append Related News in the same category inside #newsDetailArticle
        setTimeout(() => {
            const articleEl = document.getElementById('newsDetailArticle');
            const current = cachedNews.find(n => String(n.id) === String(newsId));
            if (!articleEl || !current || articleEl.querySelector('.related-explore-section')) return;

            const related = cachedNews
                .filter(n => String(n.id) !== String(newsId))
                .sort((a, b) => (a.category === current.category ? -1 : 1))
                .slice(0, 3);

            if (related.length > 0) {
                const sec = document.createElement('div');
                sec.className = 'related-explore-section';
                sec.style.cssText = 'margin-top:18px; padding-top:16px; border-top:1px solid var(--border-color);';
                sec.innerHTML = `
                    <h4 style="font-size:0.98rem; color:var(--emerald); margin-bottom:10px;">Explore Related News & Announcements</h4>
                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:10px;">
                        ${related.map(r => `
                            <div class="ng-panel" style="padding:12px; display:flex; flex-direction:column; justify-content:space-between; gap:8px;">
                                <div>
                                    <span class="feat-cat-pill" style="font-size:0.65rem;">${r.category || 'General'}</span>
                                    <h5 style="font-size:0.88rem; margin-top:6px; color:var(--text-main);">${r.title}</h5>
                                </div>
                                <button type="button" class="btn-outline open-news-detail-btn" data-news-id="${r.id}" style="min-height:32px; padding:4px 10px; font-size:0.76rem; border-color:var(--emerald); color:var(--emerald);">Explore →</button>
                            </div>
                        `).join('')}
                    </div>
                `;
                articleEl.appendChild(sec);
            }
        }, 60);
    }

    async function recordEventViewAndShowRelated(eventId) {
        try {
            const res = await fetch(`/api/events/${eventId}/view`, { method: 'POST' });
            if (res.ok) {
                const updated = await res.json();
                const target = cachedEvents.find(ev => String(ev.id) === String(eventId));
                if (target) target.view_count = updated.view_count;
                document.querySelectorAll(`[data-event-view-id="${eventId}"]`).forEach(el => {
                    el.innerText = `• ${updated.view_count} Views`;
                });
            }
        } catch (e) {}

        // Append Related Events inside #eventDetailArticle
        setTimeout(() => {
            const articleEl = document.getElementById('eventDetailArticle');
            const current = cachedEvents.find(ev => String(ev.id) === String(eventId));
            if (!articleEl || !current || articleEl.querySelector('.related-explore-section')) return;

            const related = cachedEvents
                .filter(ev => String(ev.id) !== String(eventId))
                .sort((a, b) => (a.category === current.category ? -1 : 1))
                .slice(0, 3);

            if (related.length > 0) {
                const sec = document.createElement('div');
                sec.className = 'related-explore-section';
                sec.style.cssText = 'margin-top:18px; padding-top:16px; border-top:1px solid var(--border-color);';
                sec.innerHTML = `
                    <h4 style="font-size:0.98rem; color:var(--emerald); margin-bottom:10px;">Explore Other Upcoming Events</h4>
                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(210px, 1fr)); gap:10px;">
                        ${related.map(r => `
                            <div class="ng-panel" style="padding:12px; display:flex; flex-direction:column; justify-content:space-between; gap:8px;">
                                <div>
                                    <span class="feat-cat-pill" style="font-size:0.65rem;">${r.category || 'Meetings'}</span>
                                    <h5 style="font-size:0.88rem; margin-top:6px; color:var(--text-main);">${r.title}</h5>
                                    <small style="color:var(--text-muted); font-size:0.75rem;">📅 ${r.event_date}</small>
                                </div>
                                <button type="button" class="btn-outline open-event-detail-btn" data-event-id="${r.id}" style="min-height:32px; padding:4px 10px; font-size:0.76rem; border-color:var(--emerald); color:var(--emerald);">Explore Event →</button>
                            </div>
                        `).join('')}
                    </div>
                `;
                articleEl.appendChild(sec);
            }
        }, 60);
    }

    document.addEventListener('click', (e) => {
        // Inline View: Clicking a card image opens the Zoom-in Lightbox directly without leaving the feed
        const cardImg = e.target.closest('.news-card-media img, .feat-media-box img');
        if (cardImg && !cardImg.src.includes('mocusma-logo.png')) {
            const modal = document.getElementById('mediaLightboxModal');
            const activeImg = document.getElementById('lightboxActiveImg');
            const counter = document.getElementById('lightboxCounter');
            if (modal && activeImg) {
                activeImg.src = cardImg.src;
                if (counter) counter.innerText = '1 / 1';
                modal.style.display = 'flex';
            }
            return;
        }

        // Explore News Trigger
        const newsBtn = e.target.closest('.open-news-detail-btn');
        if (newsBtn) {
            recordNewsViewAndShowRelated(newsBtn.getAttribute('data-news-id'));
            return;
        }

        // Explore Event Trigger
        const evBtn = e.target.closest('.open-event-detail-btn');
        if (evBtn) {
            recordEventViewAndShowRelated(evBtn.getAttribute('data-event-id'));
            return;
        }

        // Re-inject badges after category tab changes
        if (e.target.closest('.news-cat-card, .event-cat-card')) {
            setTimeout(injectViewBadgesOnCards, 60);
        }
    });

    setTimeout(syncCaches, 450);
})();

// =========================================================================
// PUBLIC CONTACT FORM SUBMISSION HANDLER
// =========================================================================
(function initPublicContactForm() {
    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'publicContactForm') {
            e.preventDefault();
            const btn = document.getElementById('btnSendContactMsg');
            const msg = document.getElementById('publicContactMsg');
            if (btn) btn.disabled = true;

            try {
                const res = await fetch('/api/contact', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        full_name: document.getElementById('contactFullName').value,
                        email: document.getElementById('contactEmail').value,
                        phone: document.getElementById('contactPhone').value,
                        subject: document.getElementById('contactSubject').value,
                        message: document.getElementById('contactMessage').value
                    })
                });
                const data = await res.json();
                if (msg) {
                    msg.style.color = res.ok ? '#10b981' : '#ef4444';
                    msg.innerText = res.ok ? data.message : (data.error || 'Failed to send message.');
                }
                if (res.ok) e.target.reset();
            } catch (err) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Unable to send message. Please check your connection.';
                }
            } finally {
                if (btn) btn.disabled = false;
            }
        }
    });
})();

// =========================================================================
// STUDENTS WELFARE SYSTEM CONTROLLER (CONFIDENTIAL, ACCESSIBLE, TRANSPARENT)
// =========================================================================
(function initStudentsWelfareSystem() {
    let myWelfareItems = [];

    function getStatusClass(status) {
        const s = (status || 'Submitted').toLowerCase();
        if (s === 'under review') return 'st-review';
        if (s === 'in progress') return 'st-progress';
        if (s === 'resolved' || s === 'approved') return 'st-resolved';
        if (s === 'closed') return 'st-closed';
        return 'st-submitted';
    }

    function normalizeStatusLabel(status) {
        if (status === 'Pending') return 'Submitted';
        if (status === 'Approved') return 'Resolved';
        return status || 'Submitted';
    }

    function formatDate(d) {
        if (!d) return 'Today';
        return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    }

    async function loadStudentWelfareHub() {
        const token = localStorage.getItem('mocusma_token');
        const name = localStorage.getItem('mocusma_name') || 'Student';
        const sec = document.getElementById('welfareWorkspaceSection');
        if (!sec) return;

        if (!token) {
            sec.style.display = 'none';
            return;
        }

        sec.style.display = 'flex';
        const heading = document.getElementById('welfareWelcomeHeading');
        if (heading) heading.innerText = `Welcome, ${name} — Students Welfare System`;

        try {
            const res = await fetch('/api/welfare/my-requests', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            const data = await res.json();
            myWelfareItems = Array.isArray(data) ? data : [];
            renderWelfareSummaryCards();
        } catch (e) {}
    }

    function renderWelfareSummaryCards() {
        const grid = document.getElementById('studentWelfareCardsGrid');
        if (!grid) return;

        let cSub = 0, cRev = 0, cProg = 0, cRes = 0, cClos = 0;
        myWelfareItems.forEach(item => {
            const st = normalizeStatusLabel(item.status);
            if (st === 'Submitted') cSub++;
            else if (st === 'Under Review') cRev++;
            else if (st === 'In Progress') cProg++;
            else if (st === 'Resolved') cRes++;
            else if (st === 'Closed') cClos++;
        });

        const setCnt = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
        setCnt('wfCountSubmitted', cSub);
        setCnt('wfCountReview', cRev);
        setCnt('wfCountProgress', cProg);
        setCnt('wfCountResolved', cRes);
        setCnt('wfCountClosed', cClos);

        if (myWelfareItems.length === 0) {
            grid.innerHTML = `
                <div class="ng-panel" style="grid-column: 1 / -1; text-align:center; padding:26px;">
                    <p style="color:var(--text-muted); margin-bottom:12px;">You have not submitted any welfare requests yet.</p>
                    <button type="button" id="btnEmptyStateSubmitWelfare" class="btn">+ Submit Your First Request</button>
                </div>
            `;
            return;
        }

        grid.innerHTML = myWelfareItems.map(item => {
            const label = normalizeStatusLabel(item.status);
            const cls = getStatusClass(label);
            return `
                <div class="wf-summary-card open-welfare-detail-btn" data-wf-id="${item.id}">
                    <div class="wf-card-top">
                        <span class="wf-track-code">${item.tracking_code}</span>
                        <span class="wf-status-pill ${cls}"><i class="st-dot"></i> ${label}</span>
                    </div>
                    <div class="wf-card-subject">${item.subject || item.category}</div>
                    <div style="font-size:0.8rem; color:var(--text-muted); display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">
                        ${item.description}
                    </div>
                    <div class="wf-card-meta">
                        <span>Category: <strong>${item.category}</strong></span>
                        <span>${formatDate(item.created_at)}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    function openWelfareTrackingDetails(wfId) {
        const item = myWelfareItems.find(w => String(w.id) === String(wfId));
        if (!item) return;

        const modal = document.getElementById('welfareDetailModal');
        const body = document.getElementById('welfareDetailBody');
        if (!modal || !body) return;

        const label = normalizeStatusLabel(item.status);
        const cls = getStatusClass(label);

        body.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:14px;">
                <div>
                    <small style="color:var(--text-muted); font-size:0.74rem; display:block;">TRACKING NUMBER</small>
                    <strong style="font-size:1.25rem; color:var(--emerald-bright);">${item.tracking_code}</strong>
                </div>
                <span class="wf-status-pill ${cls}" style="font-size:0.82rem; padding:6px 14px;"><i class="st-dot"></i> ${label}</span>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; background:var(--input-bg); border:1px solid var(--border-color); border-radius:12px; padding:12px; margin-bottom:14px; font-size:0.84rem;">
                <div><span style="color:var(--text-muted);">Category:</span><br><strong>${item.category}</strong></div>
                <div><span style="color:var(--text-muted);">Submission Date:</span><br><strong>${formatDate(item.created_at)}</strong></div>
            </div>

            <div style="margin-bottom:14px;">
                <small style="color:var(--text-muted); font-size:0.75rem; font-weight:700; text-transform:uppercase;">Request Subject</small>
                <h4 style="font-size:1.05rem; color:var(--text-main); margin-top:2px;">${item.subject || item.category}</h4>
            </div>

            <div style="margin-bottom:14px;">
                <small style="color:var(--text-muted); font-size:0.75rem; font-weight:700; text-transform:uppercase;">Detailed Description</small>
                <p style="font-size:0.9rem; color:var(--text-main); line-height:1.55; margin-top:4px; white-space:pre-line;">${item.description}</p>
            </div>

            ${item.supporting_info ? `
                <div style="margin-bottom:14px;">
                    <small style="color:var(--text-muted); font-size:0.75rem; font-weight:700; text-transform:uppercase;">Supporting Information</small>
                    <p style="font-size:0.86rem; color:var(--emerald-bright); margin-top:4px;">${item.supporting_info}</p>
                </div>
            ` : ''}

            <div style="background:rgba(15,61,46,0.32); border:1px solid rgba(16,185,129,0.38); border-radius:14px; padding:14px;">
                <small style="color:var(--emerald-bright); font-size:0.74rem; font-weight:800; letter-spacing:0.06em; text-transform:uppercase;">Progress Information & Updates</small>
                <p style="font-size:0.88rem; color:#ffffff; margin-top:6px; line-height:1.5;">
                    ${item.progress_notes || 'Your request is securely logged and awaiting review by authorized Welfare Officers.'}
                </p>
            </div>
        `;

        modal.style.display = 'flex';
    }

    function openResetWelfareModal() {
        const modal = document.getElementById('welfareModal');
        const stepCat = document.getElementById('welfareStepCategory');
        const receipt = document.getElementById('welfareReceiptScreen');
        const confirmBox = document.getElementById('welfareConfirmBox');
        const reviewBtn = document.getElementById('btnReviewWelfareSubmit');
        const msg = document.getElementById('welfareMsg');

        if (stepCat) stepCat.style.display = 'block';
        if (receipt) receipt.style.display = 'none';
        if (confirmBox) confirmBox.style.display = 'none';
        if (reviewBtn) reviewBtn.style.display = 'block';
        if (msg) msg.innerText = '';
        if (modal) modal.style.display = 'flex';
    }

    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnOpenNewWelfareModal' || e.target.id === 'btnEmptyStateSubmitWelfare' || e.target.closest('[data-target="welfareModal"]')) {
            openResetWelfareModal();
            return;
        }

        // Category Selection Cards
        const catCard = e.target.closest('.wf-cat-select-card');
        if (catCard) {
            document.querySelectorAll('.wf-cat-select-card').forEach(c => c.classList.remove('active'));
            catCard.classList.add('active');
            const displayInput = document.getElementById('welfareCategoryDisplay');
            if (displayInput) displayInput.value = catCard.getAttribute('data-wf-cat');
            return;
        }

        // Step 1 Confirmation Trigger
        if (e.target.id === 'btnReviewWelfareSubmit') {
            const form = document.getElementById('welfareForm');
            if (form && !form.checkValidity()) {
                form.reportValidity();
                return;
            }
            { const _el = document.getElementById('welfareConfirmBox'); if (_el) _el.style.display = 'block'; }
            e.target.style.display = 'none';
            return;
        }

        if (e.target.id === 'btnCancelWelfareConfirm') {
            { const _el = document.getElementById('welfareConfirmBox'); if (_el) _el.style.display = 'none'; }
            { const _el = document.getElementById('btnReviewWelfareSubmit'); if (_el) _el.style.display = 'block'; }
            return;
        }

        if (e.target.id === 'btnDoneWelfareReceipt') {
            { const _el = document.getElementById('welfareModal'); if (_el) _el.style.display = 'none'; }
            loadStudentWelfareHub();
            return;
        }

        // Open Request Tracking Details
        const detailCard = e.target.closest('.open-welfare-detail-btn');
        if (detailCard) {
            openWelfareTrackingDetails(detailCard.getAttribute('data-wf-id'));
            return;
        }

        if (e.target.id === 'btnLogout') {
            const sec = document.getElementById('welfareWorkspaceSection');
            if (sec) sec.style.display = 'none';
        }
    });

    // Confirmed Welfare Form Submission
    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'welfareForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const msg = document.getElementById('welfareMsg');
            const confirmBtn = document.getElementById('btnConfirmWelfareSubmit');
            if (confirmBtn) confirmBtn.disabled = true;

            try {
                const res = await fetch('/api/welfare', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                    },
                    body: JSON.stringify({
                        category: document.getElementById('welfareCategoryDisplay').value,
                        subject: document.getElementById('welfareSubject').value,
                        description: document.getElementById('welfareDesc').value,
                        supporting_info: document.getElementById('welfareSupportInfo').value
                    })
                });
                const data = await res.json();
                if (res.ok) {
                    e.target.reset();
                    { const _el = document.getElementById('welfareCategoryDisplay'); if (_el) _el.value = 'Academic'; }
                    { const _el = document.getElementById('welfareStepCategory'); if (_el) _el.style.display = 'none'; }
                    { const _el = document.getElementById('issuedTrackingNumber'); if (_el) _el.innerText = data.tracking_code; }
                    { const _el = document.getElementById('welfareReceiptScreen'); if (_el) _el.style.display = 'block'; }
                    loadStudentWelfareHub();
                } else if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = data.error || 'Submission failed.';
                }
            } catch (err) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Unable to connect to server.';
                }
            } finally {
                if (confirmBtn) confirmBtn.disabled = false;
            }
        }
    }, true);

    setTimeout(loadStudentWelfareHub, 250);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadStudentWelfareHub, 550));
})();

// =========================================================================
// WELFARE MANAGEMENT – AUTHORISED PERSONNEL CONTROLLER
// =========================================================================
(function initAuthorisedWelfareDesk() {
    let allMgmtWelfare = [];
    const STAGES = ['Submitted', 'Under Review', 'In Progress', 'Resolved', 'Closed'];

    function normalizeStage(s) {
        if (s === 'Pending') return 'Submitted';
        if (s === 'Approved') return 'Resolved';
        return s || 'Submitted';
    }

    function getBadgeClass(stage) {
        const s = stage.toLowerCase();
        if (s === 'under review') return 'st-review';
        if (s === 'in progress') return 'st-progress';
        if (s === 'resolved') return 'st-resolved';
        if (s === 'closed') return 'st-closed';
        return 'st-submitted';
    }

    function formatDate(d) {
        if (!d) return 'N/A';
        return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    }

    async function loadAuthorisedWelfareDesk() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const listDiv = document.getElementById('dedWelfareList');
        if (!token || !listDiv) return;

        if (!['President', 'Minister', 'General Secretary'].includes(role)) {
            listDiv.innerHTML = '<p style="color:#ef4444;">Access Denied: Restricted to Authorised Welfare Personnel only.</p>';
            return;
        }

        { const _el = document.getElementById('adminWelfareListView'); if (_el) _el.style.display = 'block'; }
        { const _el = document.getElementById('adminWelfareDetailView'); if (_el) _el.style.display = 'none'; }

        try {
            const res = await fetch('/api/admin/welfare', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            const data = await res.json();
            if (!res.ok) {
                listDiv.innerHTML = `<p style="color:#ef4444;">${data.error}</p>`;
                return;
            }
            allMgmtWelfare = Array.isArray(data) ? data : [];
            updateMgmtSummaryCounters();
            renderWelfareManagementTable();
        } catch (e) {
            listDiv.innerHTML = '<p style="color:#ef4444;">Unable to load welfare records.</p>';
        }
    }

    function updateMgmtSummaryCounters() {
        let total = allMgmtWelfare.length, review = 0, progress = 0, resolved = 0;
        allMgmtWelfare.forEach(w => {
            const st = normalizeStage(w.status);
            if (st === 'Under Review') review++;
            else if (st === 'In Progress') progress++;
            else if (st === 'Resolved') resolved++;
        });
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
        setVal('mgmtWfTotal', total);
        setVal('mgmtWfReview', review);
        setVal('mgmtWfProgress', progress);
        setVal('mgmtWfResolved', resolved);
    }

    function renderWelfareManagementTable() {
        const listDiv = document.getElementById('dedWelfareList');
        if (!listDiv) return;

        const q = (document.getElementById('mgmtWfSearchInput')?.value || '').toLowerCase().trim();
        const filterSt = document.getElementById('mgmtWfStatusFilter')?.value || 'All';

        const filtered = allMgmtWelfare.filter(w => {
            const st = normalizeStage(w.status);
            const matchesStatus = filterSt === 'All' || st === filterSt;
            const matchesQuery = !q ||
                (w.tracking_code || '').toLowerCase().includes(q) ||
                (w.category || '').toLowerCase().includes(q) ||
                (w.subject || '').toLowerCase().includes(q);
            return matchesStatus && matchesQuery;
        });

        if (filtered.length === 0) {
            listDiv.innerHTML = '<p style="color:var(--text-muted); padding:16px 0;">No welfare requests match the current filter.</p>';
            return;
        }

        listDiv.innerHTML = `
            <table class="wf-mgmt-table">
                <thead>
                    <tr>
                        <th>Tracking Number</th>
                        <th>Category</th>
                        <th>Submission Date</th>
                        <th>Status</th>
                        <th>Action</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map(w => {
                        const st = normalizeStage(w.status);
                        const cls = getBadgeClass(st);
                        return `
                            <tr>
                                <td data-label="Tracking Number"><strong style="color:var(--emerald-bright);">${w.tracking_code}</strong></td>
                                <td data-label="Category">${w.category}</td>
                                <td data-label="Submission Date">${formatDate(w.created_at)}</td>
                                <td data-label="Status"><span class="wf-status-pill ${cls}"><i class="st-dot"></i> ${st}</span></td>
                                <td data-label="Action">
                                    <button type="button" class="btn-outline wf-view-btn open-mgmt-wf-detail" data-wf-id="${w.id}" style="min-height:36px; padding:5px 14px; font-size:0.82rem; border-color:var(--emerald); color:var(--emerald);">View</button>
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }

    function openAuthorisedWelfareDetail(wfId) {
        const w = allMgmtWelfare.find(item => String(item.id) === String(wfId));
        if (!w) return;

        const listView = document.getElementById('adminWelfareListView');
        const detailView = document.getElementById('adminWelfareDetailView');
        const content = document.getElementById('adminWelfareDetailContent');
        if (!listView || !detailView || !content) return;

        const st = normalizeStage(w.status);
        const cls = getBadgeClass(st);
        const currentIdx = STAGES.indexOf(st);

        const timelineHtml = `
            <div class="wf-timeline">
                ${STAGES.map((stage, i) => {
                    const stateClass = i < currentIdx ? 'done' : (i === currentIdx ? 'current' : '');
                    return `
                        <div class="wf-step ${stateClass}">
                            <div class="wf-step-node">${i < currentIdx ? '✓' : (i + 1)}</div>
                            <span class="wf-step-label">${stage}</span>
                        </div>
                    `;
                }).join('')}
            </div>
        `;

        content.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
                <div>
                    <small style="color:var(--text-muted); font-size:0.74rem; display:block;">TRACKING NUMBER</small>
                    <strong style="font-size:1.3rem; color:var(--emerald-bright);">${w.tracking_code}</strong>
                </div>
                <span class="wf-status-pill ${cls}" style="font-size:0.84rem; padding:6px 14px;"><i class="st-dot"></i> ${st}</span>
            </div>

            ${timelineHtml}

            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap:10px; background:var(--input-bg); border:1px solid var(--border-color); border-radius:12px; padding:12px; margin-bottom:14px; font-size:0.84rem;">
                <div><span style="color:var(--text-muted);">Student Name:</span><br><strong>${w.full_name} (${w.membership_number})</strong></div>
                <div><span style="color:var(--text-muted);">Category:</span><br><strong>${w.category}</strong></div>
                <div><span style="color:var(--text-muted);">Submission Date:</span><br><strong>${formatDate(w.created_at)}</strong></div>
            </div>

            <div style="margin-bottom:12px;">
                <small style="color:var(--text-muted); font-size:0.74rem; font-weight:700; text-transform:uppercase;">Request Subject</small>
                <h4 style="font-size:1.05rem; color:var(--text-main); margin-top:2px;">${w.subject || w.category}</h4>
            </div>

            <div style="margin-bottom:12px;">
                <small style="color:var(--text-muted); font-size:0.74rem; font-weight:700; text-transform:uppercase;">Submitted Challenge Details</small>
                <p style="font-size:0.9rem; color:var(--text-main); line-height:1.55; margin-top:4px; white-space:pre-line;">${w.description}</p>
            </div>

            ${w.supporting_info ? `
                <div style="margin-bottom:14px;">
                    <small style="color:var(--text-muted); font-size:0.74rem; font-weight:700; text-transform:uppercase;">Supporting Information</small>
                    <p style="font-size:0.86rem; color:var(--emerald-bright); margin-top:4px;">${w.supporting_info}</p>
                </div>
            ` : ''}

            <form id="updateWelfareStatusForm" data-wf-id="${w.id}" style="background:rgba(15,61,46,0.28); border:1px solid rgba(16,185,129,0.35); border-radius:14px; padding:14px; margin-top:14px;">
                <h4 style="font-size:0.92rem; color:var(--emerald-bright); margin-bottom:10px;">Update Request Status & Official Progress Notes</h4>
                <div class="form-group">
                    <label>Workflow Status</label>
                    <select id="mgmtNextStatus">
                        ${STAGES.map(s => `<option value="${s}" ${s === st ? 'selected' : ''}>${s}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label>Progress Update Message (Visible to Student)</label>
                    <textarea id="mgmtProgressNotes" rows="2" placeholder="Provide status feedback for the student...">${w.progress_notes || ''}</textarea>
                </div>
                <button type="submit" class="btn" style="width:100%;">Save Status Update</button>
                <div id="mgmtWfUpdateMsg" class="alert-msg"></div>
            </form>
        `;

        listView.style.display = 'none';
        detailView.style.display = 'block';
    }

    document.addEventListener('click', (e) => {
        if (e.target.closest('[data-target="ministerWelfareModal"]')) {
            setTimeout(loadAuthorisedWelfareDesk, 60);
            return;
        }
        const viewBtn = e.target.closest('.open-mgmt-wf-detail');
        if (viewBtn) {
            openAuthorisedWelfareDetail(viewBtn.getAttribute('data-wf-id'));
            return;
        }
        if (e.target.id === 'btnBackToWelfareTable') {
            { const _el = document.getElementById('adminWelfareDetailView'); if (_el) _el.style.display = 'none'; }
            { const _el = document.getElementById('adminWelfareListView'); if (_el) _el.style.display = 'block'; }
        }
    });

    document.addEventListener('input', (e) => {
        if (e.target.id === 'mgmtWfSearchInput') renderWelfareManagementTable();
    });

    document.addEventListener('change', (e) => {
        if (e.target.id === 'mgmtWfStatusFilter') renderWelfareManagementTable();
    });

    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'updateWelfareStatusForm') {
            e.preventDefault();
            const wfId = e.target.getAttribute('data-wf-id');
            const msg = document.getElementById('mgmtWfUpdateMsg');
            const res = await fetch(`/api/admin/welfare/${wfId}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    status: document.getElementById('mgmtNextStatus').value,
                    progress_notes: document.getElementById('mgmtProgressNotes').value
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Status and progress update saved!' : (data.error || 'Update failed.');
            }
            if (res.ok) {
                await loadAuthorisedWelfareDesk();
                openAuthorisedWelfareDetail(wfId);
            }
        }
    });
})();

// =========================================================================
// STRICT SECURITY: CREDENTIAL ERASURE & 5-MINUTE IDLE SESSION TIMEOUT
// =========================================================================
(function initStrictSessionSecurity() {
    const IDLE_TIMEOUT_MS = 5 * 60 * 1000; // Strictly 5 minutes (300,000 ms)
    let idleTimer = null;

    function eraseLoginCredentials() {
        const form = document.getElementById('loginForm');
        const emailInput = document.getElementById('loginEmail');
        const passInput = document.getElementById('loginPassword');
        if (form) form.reset();
        if (emailInput) {
            emailInput.value = '';
            emailInput.setAttribute('autocomplete', 'off');
        }
        if (passInput) {
            passInput.value = '';
            passInput.setAttribute('autocomplete', 'new-password');
        }
    }

    function clearAllSessionData() {
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('mocusma_token') || k.startsWith('mocusma_name') || k.startsWith('mocusma_role') || k.startsWith('mocusma_mem') || k.startsWith('mocusma_instant_'))) {
                keysToRemove.push(k);
            }
        }
        keysToRemove.forEach(k => localStorage.removeItem(k));
        sessionStorage.clear();
    }

    function forceTimeoutToLogin() {
        const token = localStorage.getItem('mocusma_token');
        if (!token) return;

        clearAllSessionData();
        eraseLoginCredentials();

        // Hide all open modals and authenticated sections
        document.querySelectorAll('.modal-overlay').forEach(m => { m.style.display = 'none'; });
        document.body.classList.add('is-public-mode');
        document.body.classList.remove('is-auth-mode');

        const sidebar = document.getElementById('mocusmaSidebar');
        const showcase = document.getElementById('publicVisitorShowcase');
        const matrixSec = document.getElementById('roleMatrixSection');
        const welfareSec = document.getElementById('welfareWorkspaceSection');
        const analyticsSec = document.getElementById('saasAnalyticsSection');

        if (sidebar) sidebar.style.display = 'none';
        if (showcase) showcase.style.display = 'flex';
        if (matrixSec) matrixSec.style.display = 'none';
        if (welfareSec) welfareSec.style.display = 'none';
        if (analyticsSec) analyticsSec.style.display = 'none';

        // Reset topbar buttons to guest state
        const authGroup = document.querySelector('.nav-auth-group');
        const centerLinks = document.querySelector('.nav-center-links');
        if (centerLinks) centerLinks.style.display = '';
        if (authGroup) {
            authGroup.innerHTML = `
                <button type="button" id="navBtnMemberLogin" class="btn-outline" style="min-height:38px; padding:6px 14px; border-color:rgba(255,255,255,0.28); color:#fff;">Member Login</button>
                <button type="button" id="navBtnAdminLogin" class="btn" style="min-height:38px; padding:6px 14px;">Admin Login</button>
            `;
        }

        // Navigate directly to the clean Login Form
        const loginModal = document.getElementById('loginModal');
        const loginMsg = document.getElementById('loginMsg');
        if (loginModal) loginModal.style.display = 'flex';
        if (loginMsg) {
            loginMsg.style.color = '#f59e0b';
            loginMsg.innerText = 'Session expired after 5 minutes of inactivity. Please sign in again.';
        }
    }

    function resetIdleTimer() {
        if (idleTimer) clearTimeout(idleTimer);
        if (localStorage.getItem('mocusma_token')) {
            idleTimer = setTimeout(forceTimeoutToLogin, IDLE_TIMEOUT_MS);
        }
    }

    // Track user activity to reset the 5-minute countdown
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'].forEach(evt => {
        document.addEventListener(evt, resetIdleTimer, { passive: true });
    });

    // Erase login credentials whenever login modal opens, closes, or submits
    document.addEventListener('click', (e) => {
        if (e.target.closest('#navBtnMemberLogin, #navBtnAdminLogin, #heroBtnLogin, [data-pub-action="login"]')) {
            eraseLoginCredentials();
            const loginMsg = document.getElementById('loginMsg');
            if (loginMsg) loginMsg.innerText = '';
        }
        if (e.target.closest('[data-close="loginModal"]') || e.target.id === 'loginModal') {
            eraseLoginCredentials();
        }
        if (e.target.id === 'btnLogout') {
            if (idleTimer) clearTimeout(idleTimer);
            clearAllSessionData();
            eraseLoginCredentials();
        }
    });

    document.getElementById('loginForm')?.addEventListener('submit', () => {
        setTimeout(() => {
            eraseLoginCredentials();
            resetIdleTimer();
        }, 350);
    });

    window.addEventListener('beforeunload', eraseLoginCredentials);

    // Initialize on load
    eraseLoginCredentials();
    resetIdleTimer();
})();

// =========================================================================
// DATABASE RESTORE (.JSON IMPORT) CONTROLLER
// =========================================================================
(function initDatabaseRestoreTool() {
    let parsedBackupPayload = null;

    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnPrepareRestore') {
            const fileInput = document.getElementById('restoreJsonFile');
            const msg = document.getElementById('restoreStatusMsg');
            const banner = document.getElementById('restoreConfirmBanner');
            const preview = document.getElementById('restorePreviewText');

            if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Please select a .JSON backup file first.';
                }
                return;
            }

            const file = fileInput.files[0];
            const reader = new FileReader();
            reader.onload = function(evt) {
                try {
                    const data = JSON.parse(evt.target.result);
                    if (!data || typeof data.tables !== 'object') {
                        throw new Error('Invalid MoCUSMA backup format (missing tables object).');
                    }
                    parsedBackupPayload = data;
                    const tableNames = Object.keys(data.tables);
                    const totalRows = tableNames.reduce((sum, k) => sum + (Array.isArray(data.tables[k]) ? data.tables[k].length : 0), 0);

                    if (msg) msg.innerText = '';
                    if (preview) {
                        preview.innerText = `Ready to restore ${totalRows} records across ${tableNames.length} tables from "${file.name}".`;
                    }
                    if (banner) banner.style.display = 'block';
                    e.target.style.display = 'none';
                } catch (err) {
                    parsedBackupPayload = null;
                    if (msg) {
                        msg.style.color = '#ef4444';
                        msg.innerText = 'Invalid JSON file: ' + err.message;
                    }
                }
            };
            reader.readAsText(file);
            return;
        }

        if (e.target.id === 'btnCancelRestore') {
            parsedBackupPayload = null;
            { const _el = document.getElementById('restoreConfirmBanner'); if (_el) _el.style.display = 'none'; }
            { const _el = document.getElementById('btnPrepareRestore'); if (_el) _el.style.display = 'block'; }
            return;
        }
    });

    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'databaseRestoreForm') {
            e.preventDefault();
            const msg = document.getElementById('restoreStatusMsg');
            const execBtn = document.getElementById('btnExecuteRestore');

            if (!parsedBackupPayload) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Please verify a backup file before executing restore.';
                }
                return;
            }

            if (execBtn) execBtn.disabled = true;
            if (msg) {
                msg.style.color = '#facc15';
                msg.innerText = 'Restoring database tables... Please wait.';
            }

            try {
                const res = await fetch('/api/admin/restore', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                    },
                    body: JSON.stringify({
                        tables: parsedBackupPayload.tables,
                        mode: document.getElementById('restoreModeSelect')?.value || 'merge'
                    })
                });
                const result = await res.json();
                if (res.ok) {
                    const summaryText = Object.entries(result.summary || {})
                        .map(([tbl, cnt]) => `${tbl}: ${cnt}`)
                        .join(', ');
                    if (msg) {
                        msg.style.color = '#10b981';
                        msg.innerText = `${result.message} (${summaryText || 'All records up to date'})`;
                    }
                    e.target.reset();
                    parsedBackupPayload = null;
                    { const _el = document.getElementById('restoreConfirmBanner'); if (_el) _el.style.display = 'none'; }
                    { const _el = document.getElementById('btnPrepareRestore'); if (_el) _el.style.display = 'block'; }
                } else if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = result.error || 'Database restore failed.';
                }
            } catch (err) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Network error during database restore.';
                }
            } finally {
                if (execBtn) execBtn.disabled = false;
            }
        }
    });
})();

// =========================================================================
// SUPER ADMIN SECURITY ALERTS MANAGER
// =========================================================================
(function initSecurityAlertsManager() {
    async function loadActiveSecurityAlerts() {
        const token = localStorage.getItem('mocusma_token');
        const listDiv = document.getElementById('adminSecurityAlertsList');
        const countSpan = document.getElementById('secModalAlertCount');
        if (!token || !listDiv) return;

        try {
            const res = await fetch('/api/admin/security-alerts', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            const alerts = await res.json();
            if (!res.ok) {
                listDiv.innerHTML = `<p style="color:#ef4444; font-size:0.84rem;">${alerts.error}</p>`;
                return;
            }
            if (countSpan) countSpan.innerText = alerts.length;

            if (alerts.length === 0) {
                listDiv.innerHTML = '<p style="color:var(--emerald); font-size:0.85rem;">All clear — no unacknowledged security alerts.</p>';
                return;
            }

            listDiv.innerHTML = alerts.map(a => `
                <div class="user-row" style="display:flex; justify-content:space-between; align-items:center; gap:10px; font-size:0.82rem;">
                    <div>
                        <strong style="color:#f87171;">${a.actor_name || 'System'}</strong>: ${a.action}<br>
                        <small style="color:var(--text-muted);">${new Date(a.created_at).toLocaleString()}</small>
                    </div>
                    <button type="button" class="btn-outline ack-single-alert-btn" data-alert-id="${a.id}" style="min-height:30px; padding:3px 10px; font-size:0.75rem; flex-shrink:0;">Acknowledge</button>
                </div>
            `).join('');
        } catch (e) {
            listDiv.innerHTML = '<p style="color:#ef4444; font-size:0.84rem;">Unable to load security alerts.</p>';
        }
    }

    async function acknowledgeAlert(alertId = null) {
        const token = localStorage.getItem('mocusma_token');
        if (!token) return;
        await fetch('/api/admin/security-alerts/acknowledge', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify(alertId ? { alert_id: alertId } : {})
        });
        await loadActiveSecurityAlerts();
        // Refresh dashboard KPI matrix counters immediately
        const res = await fetch('/api/workspace/metrics', { headers: { 'Authorization': 'Bearer ' + token } });
        if (res.ok) {
            const data = await res.json();
            const grid = document.getElementById('roleStatsMatrixGrid');
            if (grid && Array.isArray(data.matrix)) {
                const toneColors = { emerald: 'var(--emerald)', amber: '#f59e0b', red: '#ef4444', default: 'var(--text-main)' };
                grid.innerHTML = data.matrix.map(m => `
                    <div class="kpi-card" style="padding: 14px 16px;">
                        <div class="kpi-top" style="margin-bottom: 6px;"><span class="kpi-label">${m.label}</span></div>
                        <div class="kpi-value" style="font-size: 1.35rem; color: ${toneColors[m.tone] || 'var(--text-main)'};">${m.value}</div>
                        <div class="kpi-sub">${m.sub}</div>
                    </div>
                `).join('');
            }
        }
    }

    document.addEventListener('click', (e) => {
        if (e.target.closest('[data-target="adminSecurityModal"]')) {
            setTimeout(loadActiveSecurityAlerts, 60);
            return;
        }
        const singleBtn = e.target.closest('.ack-single-alert-btn');
        if (singleBtn) {
            acknowledgeAlert(singleBtn.getAttribute('data-alert-id'));
            return;
        }
        if (e.target.id === 'btnAckAllAlerts') {
            acknowledgeAlert(null);
        }
    });
})();


// =========================================================================
// USERNAME / EMAIL LOGIN & CONFIRMED PASSWORD UPDATE CONTROLLER
// =========================================================================
(function initUsernameLoginAndConfirmedPassword() {
    // Handle 2-step Password Confirmation inside Profile Modal
    document.addEventListener('click', (e) => {
        if (e.target.id === 'btnReviewPassUpdate') {
            const curr = document.getElementById('currPassword')?.value || '';
            const next = document.getElementById('newPassword')?.value || '';
            const conf = document.getElementById('confirmNewPassword')?.value || '';
            const msg = document.getElementById('passChangeMsg');

            if (!curr || !next || !conf) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Please fill in current password, new password, and confirmation.';
                }
                return;
            }
            if (next !== conf) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'New password and confirmation password do not match.';
                }
                return;
            }
            if (msg) msg.innerText = '';
            { const _el = document.getElementById('passConfirmBox'); if (_el) _el.style.display = 'block'; }
            e.target.style.display = 'none';
            return;
        }

        if (e.target.id === 'btnCancelPassUpdate') {
            { const _el = document.getElementById('passConfirmBox'); if (_el) _el.style.display = 'none'; }
            { const _el = document.getElementById('btnReviewPassUpdate'); if (_el) _el.style.display = 'block'; }
        }
    });

    // Intercept #changePasswordForm submission to verify confirmation match before calling API
    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'changePasswordForm') {
            e.preventDefault();
            e.stopImmediatePropagation();

            const currPassword = document.getElementById('currPassword').value;
            const newPassword = document.getElementById('newPassword').value;
            const confirmNewPassword = document.getElementById('confirmNewPassword').value;
            const msg = document.getElementById('passChangeMsg');

            if (newPassword !== confirmNewPassword) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Passwords do not match. Please verify and try again.';
                }
                return;
            }

            try {
                const res = await fetch('/api/me/password', {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                    },
                    body: JSON.stringify({ currentPassword: currPassword, newPassword })
                });
                const data = await res.json();
                if (msg) {
                    msg.style.color = res.ok ? '#10b981' : '#ef4444';
                    msg.innerText = res.ok ? 'Password updated and confirmed successfully!' : (data.error || 'Failed to update password.');
                }
                if (res.ok) {
                    e.target.reset();
                    { const _el = document.getElementById('passConfirmBox'); if (_el) _el.style.display = 'none'; }
                    { const _el = document.getElementById('btnReviewPassUpdate'); if (_el) _el.style.display = 'block'; }
                }
            } catch (err) {
                if (msg) {
                    msg.style.color = '#ef4444';
                    msg.innerText = 'Unable to reach server.';
                }
            }
        }
    }, true);
})();



// =========================================================================
// SINGLE AUTHORITATIVE GENERAL SECRETARY & SIDEBAR CONTROLLER (NO DUPLICATES)
// =========================================================================
(function initCleanAuthoritativeSecretarySystem() {
    let secState = {
        meetings: [],
        records: [],
        resolutions: [],
        actions: [],
        correspondence: [],
        notifications: [],
        activeView: 'dashboard'
    };

    const MODULE_SPECS = {
        meetings: {
            kicker: 'MEETINGS & GOVERNANCE',
            title: 'Meeting Management & Scheduling',
            sub: 'Schedule official MoCUSMA meetings, venues, invitations, and briefing documents.',
            btnText: '+ Schedule Meeting'
        },
        agenda: {
            kicker: 'MEETINGS & GOVERNANCE',
            title: 'Meeting Agendas',
            sub: 'Prepare, organise, and update structured MoCUSMA meeting agendas.',
            btnText: '+ Create Meeting Agenda',
            editor: { type: 'agenda', modalTitle: 'Create Meeting Agenda', lblT: 'Meeting Title / Reference *', lblB: 'Structured Agenda Items *', out: false, doc: false }
        },
        minutes: {
            kicker: 'MEETINGS & GOVERNANCE',
            title: 'Meeting Minutes',
            sub: 'Prepare meeting minutes, record discussions, and maintain documented outcomes.',
            btnText: '+ Prepare Meeting Minutes',
            editor: { type: 'minutes', modalTitle: 'Prepare Official Meeting Minutes', lblT: 'Meeting Title *', lblB: 'Meeting Discussions & Proceedings *', out: true, doc: false }
        },
        attendance: {
            kicker: 'MEETINGS & GOVERNANCE',
            title: 'Meeting Attendance Register & Quorum',
            sub: 'Select a scheduled meeting below to record Present, Absent, and Apology members and verify Quorum.',
            btnText: '+ Schedule Meeting'
        },
        resolution: {
            kicker: 'MEETINGS & GOVERNANCE',
            title: 'Resolutions Management',
            sub: 'Preserve official MoCUSMA resolutions and executive decisions for future reference.',
            btnText: '+ Record Resolution',
            editor: { type: 'resolution', modalTitle: 'Record Official Resolution', lblT: 'Resolution Title *', lblB: 'Resolution Details & Justification *', out: true, doc: false }
        },
        actions: {
            kicker: 'MEETINGS & GOVERNANCE',
            title: 'Resolution & Action Tracker',
            sub: 'Monitor agreed follow-up actions, responsible persons, due dates, and completion status.',
            btnText: '+ Log Follow-Up Action'
        },
        record: {
            kicker: 'RECORDS & DOCUMENTS',
            title: 'Records Management',
            sub: 'Organise, search, filter, and retrieve MoCUSMA official records.',
            btnText: '+ New Official Record',
            editor: { type: 'record', modalTitle: 'Create Official Record', lblT: 'Record Title *', lblB: 'Record Content & Details *', out: false, doc: false }
        },
        document: {
            kicker: 'RECORDS & DOCUMENTS',
            title: 'Official Documents Repository',
            sub: 'Central structured repository for MoCUSMA constitutions, policies, and official documents.',
            btnText: '+ Add Official Document',
            editor: { type: 'document', modalTitle: 'Register Official Document', lblT: 'Document Title *', lblB: 'Document Summary & Contents *', out: false, doc: true }
        },
        approvals: {
            kicker: 'RECORDS & DOCUMENTS',
            title: 'Document Approvals & Version Control',
            sub: 'Review draft documents and transition verified records to Approved Official status.',
            btnText: '+ Add Official Document',
            editor: { type: 'document', modalTitle: 'Register Official Document', lblT: 'Document Title *', lblB: 'Document Summary & Contents *', out: false, doc: true }
        },
        archive: {
            kicker: 'RECORDS & DOCUMENTS',
            title: 'Digital Archive & Advanced Search',
            sub: 'Search and retrieve historical MoCUSMA records, minutes, resolutions, and PDFs across all categories.',
            btnText: '+ Archive Document',
            editor: { type: 'document', modalTitle: 'Archive Official Document', lblT: 'Document Title *', lblB: 'Document Summary & Contents *', out: false, doc: true }
        },
        correspondence: {
            kicker: 'COMMUNICATION',
            title: 'Official Correspondence Register',
            sub: 'Register incoming and outgoing official communications with reference numbers and attachments.',
            btnText: '+ Register Correspondence'
        },
        notifications: {
            kicker: 'COMMUNICATION',
            title: 'Notifications & Secretariat Reminders',
            sub: 'Automated reminders for upcoming meetings, pending minutes, and action deadlines.',
            btnText: '+ Schedule Meeting'
        },
        reports: {
            kicker: 'REPORTS',
            title: 'Secretariat Governance Reports',
            sub: 'Generate printable summaries of meetings, resolutions, action items, and correspondence.',
            btnText: 'Print / Export Report'
        }
    };

    function hideSidebar() {
        document.body.classList.add('sidebar-hidden');
        document.getElementById('mocusmaSidebar')?.classList.remove('open');
        document.getElementById('sidebarBackdrop')?.classList.remove('show');
    }

    function toggleSidebar() {
        const sb = document.getElementById('mocusmaSidebar');
        const bd = document.getElementById('sidebarBackdrop');
        if (window.innerWidth <= 900) {
            document.body.classList.remove('sidebar-hidden');
            if (sb) {
                sb.style.display = 'flex';
                sb.classList.toggle('open');
            }
            if (bd) bd.classList.toggle('show', sb?.classList.contains('open'));
        } else {
            const isHidden = document.body.classList.contains('sidebar-hidden');
            document.body.classList.toggle('sidebar-hidden', !isHidden);
            if (sb && isHidden) sb.style.display = 'flex';
        }
    }

    function ensureTopbarMenuBtn() {
        const token = localStorage.getItem('mocusma_token');
        const authGroup = document.querySelector('.nav-auth-group');
        if (!token || !authGroup) return;
        if (!document.getElementById('btnUniversalSidebarToggle')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'btnUniversalSidebarToggle';
            btn.className = 'sidebar-menu-toggle-btn';
            btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg><span>Menu</span>`;
            authGroup.insertBefore(btn, authGroup.firstChild);
        }
    }

    function renderSecretarySidebar() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('dynamicSidebarNav');
        if (!token || role !== 'General Secretary' || !nav) return;

        const ico = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>';
        const dashIco = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';

        nav.innerHTML = `
            <div class="sidebar-group-label">MAIN WORKSPACE</div>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'dashboard' ? 'active' : ''}" data-sec-view="dashboard"><span class="nav-ico">${dashIco}</span><span class="nav-label">Dashboard</span></button>

            <div class="sidebar-group-label">MEETINGS & GOVERNANCE</div>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'meetings' ? 'active' : ''}" data-sec-view="meetings"><span class="nav-ico">${ico}</span><span class="nav-label">Meeting Management</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'agenda' ? 'active' : ''}" data-sec-view="agenda"><span class="nav-ico">${ico}</span><span class="nav-label">Meeting Agendas</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'minutes' ? 'active' : ''}" data-sec-view="minutes"><span class="nav-ico">${ico}</span><span class="nav-label">Meeting Minutes</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'attendance' ? 'active' : ''}" data-sec-view="attendance"><span class="nav-ico">${ico}</span><span class="nav-label">Attendance Register</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'resolution' ? 'active' : ''}" data-sec-view="resolution"><span class="nav-ico">${ico}</span><span class="nav-label">Resolutions</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'actions' ? 'active' : ''}" data-sec-view="actions"><span class="nav-ico">${ico}</span><span class="nav-label">Action Tracker</span></button>

            <div class="sidebar-group-label">RECORDS & DOCUMENTS</div>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'record' ? 'active' : ''}" data-sec-view="record"><span class="nav-ico">${ico}</span><span class="nav-label">Records Management</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'document' ? 'active' : ''}" data-sec-view="document"><span class="nav-ico">${ico}</span><span class="nav-label">Official Documents</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'approvals' ? 'active' : ''}" data-sec-view="approvals"><span class="nav-ico">${ico}</span><span class="nav-label">Document Approvals</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'archive' ? 'active' : ''}" data-sec-view="archive"><span class="nav-ico">${ico}</span><span class="nav-label">Digital Archive</span></button>

            <div class="sidebar-group-label">COMMUNICATION</div>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'correspondence' ? 'active' : ''}" data-sec-view="correspondence"><span class="nav-ico">${ico}</span><span class="nav-label">Correspondence</span></button>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'notifications' ? 'active' : ''}" data-sec-view="notifications"><span class="nav-ico">${ico}</span><span class="nav-label">Notifications</span></button>

            <div class="sidebar-group-label">REPORTS</div>
            <button type="button" class="sidebar-link sec-suite-nav ${secState.activeView === 'reports' ? 'active' : ''}" data-sec-view="reports"><span class="nav-ico">${ico}</span><span class="nav-label">Secretariat Reports</span></button>

            <div class="sidebar-group-label">ACCOUNT</div>
            <button type="button" class="sidebar-link" data-type="profile"><span class="nav-ico">${ico}</span><span class="nav-label">Account Settings</span></button>
            <button type="button" id="secSidebarLogoutBtn" class="sidebar-link"><span class="nav-ico">${ico}</span><span class="nav-label">Logout</span></button>
        `;
    }

    async function loadSecretariatData() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const name = localStorage.getItem('mocusma_name') || 'General Secretary';
        const secPanel = document.getElementById('generalSecretaryWorkspace');

        if (!secPanel) return;
        if (!token || role !== 'General Secretary') {
            secPanel.style.display = 'none';
            return;
        }

        secPanel.style.display = 'flex';
        const genericMatrix = document.getElementById('roleMatrixSection');
        const welfareHub = document.getElementById('welfareWorkspaceSection');
        if (genericMatrix) genericMatrix.style.display = 'none';
        if (welfareHub) welfareHub.style.display = 'none';

        const welcomeTitle = document.getElementById('secWelcomeTitle');
        if (welcomeTitle) welcomeTitle.innerText = `Welcome back, ${name}`;

        renderSecretarySidebar();

        try {
            const res = await fetch('/api/secretary/full-dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            secState.meetings = data.meetings || [];
            secState.records = data.records || [];
            secState.resolutions = data.resolutions || [];
            secState.actions = data.actions || [];
            secState.correspondence = data.correspondence || [];
            secState.notifications = data.notifications || [];

            const setCard = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
            setCard('secCardMeetings', data.cards.upcomingMeetings);
            setCard('secCardPendingMin', data.cards.pendingMinutes);
            setCard('secCardResolutions', data.cards.totalResolutions);
            setCard('secCardActions', data.cards.outstandingActions);
            setCard('secCardPendingDocs', data.cards.pendingDocuments);
            setCard('secCardCorr', data.cards.recentCorrespondence);

            renderOverviewFeeds();
            if (secState.activeView !== 'dashboard') {
                switchToSubmodule(secState.activeView, false);
            }
        } catch (e) {}
    }

    function renderOverviewFeeds() {
        const upMtgs = secState.meetings.filter(m => m.status === 'Upcoming').slice(0, 4);
        document.getElementById('feedUpcomingMeetings').innerHTML = upMtgs.length ? upMtgs.map(m => `
            <div class="user-row" style="font-size:0.84rem;">
                <strong style="color:var(--emerald-bright);">${m.meeting_ref} — ${m.title}</strong><br>
                <small style="color:var(--text-muted);">${m.meeting_date} at ${m.meeting_time} • Venue: ${m.venue}</small>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No upcoming meetings scheduled.</p>';

        const recList = secState.records.slice(0, 4);
        document.getElementById('feedRecentRecords').innerHTML = recList.length ? recList.map(r => `
            <div class="user-row" style="font-size:0.84rem;">
                <strong style="color:var(--emerald-bright);">${r.ref_number}</strong> — ${r.title}<br>
                <small style="color:var(--text-muted);">${r.module_type.toUpperCase()} • Status: ${r.approval_status || 'Draft'} (v${r.version_num || 1})</small>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No official records logged yet.</p>';

        const resList = secState.resolutions.slice(0, 4);
        document.getElementById('feedRecentResolutions').innerHTML = resList.length ? resList.map(r => `
            <div class="user-row" style="font-size:0.84rem;">
                <strong style="color:#60a5fa;">${r.ref_number}</strong> — ${r.title}<br>
                <small style="color:var(--text-muted);">Recorded: ${r.record_date}</small>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No resolutions recorded yet.</p>';

        const outActs = secState.actions.filter(a => a.status !== 'Completed').slice(0, 4);
        document.getElementById('feedOutstandingActions').innerHTML = outActs.length ? outActs.map(a => `
            <div class="user-row" style="font-size:0.84rem;">
                <strong style="color:#c084fc;">${a.action_ref}</strong> — ${a.action_title}<br>
                <small style="color:var(--text-muted);">Assigned: ${a.responsible_person} • Due: ${a.due_date} [${a.status}]</small>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">All follow-up actions are completed.</p>';

        document.getElementById('feedSecNotifications').innerHTML = secState.notifications.length ? secState.notifications.map(n => `
            <div class="user-row" style="font-size:0.84rem;">
                <span class="feat-cat-pill" style="margin-right:6px;">${n.type}</span> ${n.text}
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No new notifications or reminders.</p>';
    }

    function switchToSubmodule(viewKey, shouldScroll = true) {
        secState.activeView = viewKey;
        const overviewEl = document.getElementById('secDashboardOverviewFeeds');
        const subCardEl = document.getElementById('secActiveSubmoduleCard');

        document.querySelectorAll('.sec-suite-nav').forEach(b => {
            b.classList.toggle('active', b.getAttribute('data-sec-view') === viewKey);
        });

        if (viewKey === 'dashboard') {
            if (overviewEl) overviewEl.style.display = 'grid';
            if (subCardEl) subCardEl.style.display = 'none';
            if (shouldScroll) {
                document.getElementById('generalSecretaryWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            return;
        }

        if (overviewEl) overviewEl.style.display = 'none';
        if (subCardEl) subCardEl.style.display = 'block';

        const spec = MODULE_SPECS[viewKey] || MODULE_SPECS.record;
        { const _el = document.getElementById('secActiveModuleKicker'); if (_el) _el.innerText = spec.kicker; }
        { const _el = document.getElementById('secActiveModuleTitle'); if (_el) _el.innerText = spec.title; }
        { const _el = document.getElementById('secActiveModuleSub'); if (_el) _el.innerText = spec.sub; }

        const primaryBtn = document.getElementById('btnOpenSecPrimaryAction');
        if (primaryBtn) {
            primaryBtn.innerText = spec.btnText;
            primaryBtn.setAttribute('data-create-for', viewKey);
        }

        renderSubmoduleRows(viewKey);

        if (shouldScroll && subCardEl) {
            setTimeout(() => subCardEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
        }
    }

    function renderSubmoduleRows(viewKey) {
        const container = document.getElementById('secRecordsTableContainer');
        if (!container) return;
        const q = (document.getElementById('secSearchInput')?.value || '').toLowerCase().trim();

        if (viewKey === 'meetings' || viewKey === 'attendance') {
            const list = secState.meetings.filter(m => !q || m.title.toLowerCase().includes(q) || m.meeting_ref.toLowerCase().includes(q) || m.venue.toLowerCase().includes(q));
            container.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Reference</th><th>Meeting Title</th><th>Date & Time</th><th>Venue</th><th>Status</th><th>Actions</th></tr></thead>
                    <tbody>
                        ${list.map(m => `
                            <tr>
                                <td data-label="Reference"><strong style="color:var(--emerald-bright);">${m.meeting_ref}</strong></td>
                                <td data-label="Title"><strong>${m.title}</strong><br><small style="color:var(--text-muted);">${m.meeting_type}</small></td>
                                <td data-label="Date & Time">${m.meeting_date} • ${m.meeting_time}</td>
                                <td data-label="Venue">${m.venue}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${m.status}</span></td>
                                <td data-label="Actions">
                                    <button type="button" class="btn-outline open-att-reg-btn" data-mtg-id="${m.id}" data-mtg-title="${m.meeting_ref}: ${m.title}" style="min-height:34px; padding:4px 12px; font-size:0.8rem; border-color:var(--emerald); color:var(--emerald);">Attendance & Quorum</button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:16px;">No meetings scheduled yet. Click <strong>+ Schedule Meeting</strong> above to create one.</p>';
            return;
        }

        if (viewKey === 'actions') {
            const list = secState.actions.filter(a => !q || a.action_ref.toLowerCase().includes(q) || a.action_title.toLowerCase().includes(q) || a.responsible_person.toLowerCase().includes(q));
            container.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Action Ref</th><th>Resolution</th><th>Action Item</th><th>Responsible Person</th><th>Due Date</th><th>Status</th><th>Update</th></tr></thead>
                    <tbody>
                        ${list.map(a => `
                            <tr>
                                <td data-label="Action Ref"><strong style="color:#c084fc;">${a.action_ref}</strong></td>
                                <td data-label="Resolution">${a.resolution_ref}</td>
                                <td data-label="Action Item"><strong>${a.action_title}</strong><br><small style="color:var(--text-muted);">${a.remarks || ''}</small></td>
                                <td data-label="Responsible">${a.responsible_person}</td>
                                <td data-label="Due Date">${a.due_date}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${a.status}</span></td>
                                <td data-label="Update">
                                    <select class="quick-action-status-sel" data-act-id="${a.id}" style="min-height:34px; padding:4px 8px; border-radius:8px; background:var(--input-bg); color:var(--text-main); border:1px solid var(--border-color); font-size:0.8rem;">
                                        <option value="Pending" ${a.status === 'Pending' ? 'selected' : ''}>Pending</option>
                                        <option value="In Progress" ${a.status === 'In Progress' ? 'selected' : ''}>In Progress</option>
                                        <option value="Completed" ${a.status === 'Completed' ? 'selected' : ''}>Completed</option>
                                    </select>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:16px;">No resolution follow-up actions logged yet. Click <strong>+ Log Follow-Up Action</strong> above to add one.</p>';
            return;
        }

        if (viewKey === 'correspondence') {
            const list = secState.correspondence.filter(c => !q || c.corr_ref.toLowerCase().includes(q) || c.subject.toLowerCase().includes(q) || c.sender.toLowerCase().includes(q) || c.recipient.toLowerCase().includes(q));
            container.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Ref Number</th><th>Direction</th><th>Subject</th><th>Sender → Recipient</th><th>Date</th><th>Attachment</th></tr></thead>
                    <tbody>
                        ${list.map(c => `
                            <tr>
                                <td data-label="Ref Number"><strong style="color:var(--emerald-bright);">${c.corr_ref}</strong></td>
                                <td data-label="Direction"><span class="feat-cat-pill">${c.direction}</span></td>
                                <td data-label="Subject"><strong>${c.subject}</strong><br><small style="color:var(--text-muted);">${c.notes || ''}</small></td>
                                <td data-label="Parties">${c.sender} → <strong>${c.recipient}</strong></td>
                                <td data-label="Date">${c.corr_date}</td>
                                <td data-label="Attachment">${c.attachment_url ? `<a href="${c.attachment_url}" target="_blank" style="color:var(--emerald); text-decoration:underline;">Open File ↗</a>` : '—'}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:16px;">No official correspondence registered yet. Click <strong>+ Register Correspondence</strong> above to add one.</p>';
            return;
        }

        if (viewKey === 'approvals' || viewKey === 'archive') {
            const list = secState.records.filter(r => !q || r.ref_number.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.category.toLowerCase().includes(q));
            container.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Reference</th><th>Type</th><th>Title</th><th>Version</th><th>Approval Status</th><th>Governance Action</th></tr></thead>
                    <tbody>
                        ${list.map(r => `
                            <tr>
                                <td data-label="Reference"><strong style="color:var(--emerald-bright);">${r.ref_number}</strong></td>
                                <td data-label="Type">${r.module_type.toUpperCase()}</td>
                                <td data-label="Title"><strong>${r.title}</strong><br><small style="color:var(--text-muted);">${r.category} • ${r.record_date}</small></td>
                                <td data-label="Version">v${r.version_num || 1}.0</td>
                                <td data-label="Status"><span class="feat-cat-pill">${r.approval_status || 'Draft'}</span></td>
                                <td data-label="Action">
                                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                                        <button type="button" class="btn-outline sec-view-doc-btn" data-sec-id="${r.id}" style="min-height:32px; padding:3px 10px; font-size:0.78rem;">Preview</button>
                                        ${r.approval_status !== 'Approved' ? `<button type="button" class="btn approve-sec-doc-btn" data-doc-id="${r.id}" style="min-height:32px; padding:3px 10px; font-size:0.78rem;">Mark Approved</button>` : ''}
                                    </div>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:16px;">No archived records found.</p>';
            return;
        }

        if (viewKey === 'notifications') {
            container.innerHTML = secState.notifications.length ? secState.notifications.map(n => `
                <div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">${n.type}</span> ${n.text}</div>
            `).join('') : '<p style="color:var(--text-muted); padding:16px;">All caught up — no pending secretariat notifications.</p>';
            return;
        }

        if (viewKey === 'reports') {
            container.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:14px;">
                    <div class="ng-panel"><h4>Total Scheduled Meetings</h4><strong style="font-size:1.6rem; color:var(--emerald);">${secState.meetings.length}</strong></div>
                    <div class="ng-panel"><h4>Total Official Records & Docs</h4><strong style="font-size:1.6rem; color:#60a5fa;">${secState.records.length}</strong></div>
                    <div class="ng-panel"><h4>Recorded Resolutions</h4><strong style="font-size:1.6rem; color:#facc15;">${secState.resolutions.length}</strong></div>
                    <div class="ng-panel"><h4>Tracked Action Items</h4><strong style="font-size:1.6rem; color:#c084fc;">${secState.actions.length}</strong></div>
                </div>
            `;
            return;
        }

        const modList = secState.records.filter(r => r.module_type === viewKey && (!q || r.ref_number.toLowerCase().includes(q) || r.title.toLowerCase().includes(q)));
        const spec = MODULE_SPECS[viewKey] || MODULE_SPECS.record;
        container.innerHTML = modList.length ? `
            <table class="wf-mgmt-table">
                <thead><tr><th>Reference</th><th>Title</th><th>Category</th><th>Date</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                    ${modList.map(r => `
                        <tr>
                            <td data-label="Reference"><strong style="color:var(--emerald-bright);">${r.ref_number}</strong></td>
                            <td data-label="Title"><strong>${r.title}</strong></td>
                            <td data-label="Category">${r.category}</td>
                            <td data-label="Date">${r.record_date}</td>
                            <td data-label="Status"><span class="feat-cat-pill">${r.approval_status || 'Draft'} (v${r.version_num || 1})</span></td>
                            <td data-label="Actions">
                                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                                    <button type="button" class="btn-outline sec-view-doc-btn" data-sec-id="${r.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem; border-color:var(--emerald); color:var(--emerald);">View Document</button>
                                    <button type="button" class="btn-outline sec-edit-doc-btn" data-sec-id="${r.id}" style="min-height:34px; padding:4px 10px; font-size:0.8rem;">Edit</button>
                                </div>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        ` : `<p style="color:var(--text-muted); padding:16px;">No items recorded in <strong>${spec.title}</strong> yet. Click <strong>${spec.btnText}</strong> above to add one.</p>`;
    }

    function openCreateOrEditModal(viewKey, existingItem = null) {
        const key = (viewKey || secState.activeView || 'record').toLowerCase().trim();
        const today = new Date().toISOString().slice(0, 10);

        if (key === 'meetings' || key === 'attendance' || key === 'notifications') {
            { const _el = document.getElementById('mtgFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('mtgDate'); if (_el) _el.value = today; }
            { const _el = document.getElementById('secMeetingModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }
        if (key === 'actions') {
            { const _el = document.getElementById('actFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('actDueDate'); if (_el) _el.value = today; }
            { const _el = document.getElementById('secActionModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }
        if (key === 'correspondence') {
            { const _el = document.getElementById('corrFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('corrDate'); if (_el) _el.value = today; }
            { const _el = document.getElementById('secCorrespondenceModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }
        if (key === 'reports') {
            window.print();
            return;
        }

        const spec = MODULE_SPECS[key] || MODULE_SPECS.record;
        const ed = spec.editor || MODULE_SPECS.record.editor;

        { const _el = document.getElementById('secEditorModalTitle'); if (_el) _el.innerText = existingItem ? `Edit ${spec.title}` : ed.modalTitle; }
        { const _el = document.getElementById('lblSecTitle'); if (_el) _el.innerText = ed.lblT; }
        { const _el = document.getElementById('lblSecBody'); if (_el) _el.innerText = ed.lblB; }
        { const _el = document.getElementById('grpSecOutcomes'); if (_el) _el.style.display = ed.out ? 'block' : 'none'; }
        { const _el = document.getElementById('grpSecDocMeta'); if (_el) _el.style.display = ed.doc ? 'grid' : 'none'; }
        { const _el = document.getElementById('secFormMsg'); if (_el) _el.innerText = ''; }

        { const _el = document.getElementById('secEditId'); if (_el) _el.value = existingItem ? existingItem.id : ''; }
        { const _el = document.getElementById('secModuleType'); if (_el) _el.value = existingItem ? existingItem.module_type : ed.type; }
        { const _el = document.getElementById('secTitleInput'); if (_el) _el.value = existingItem ? existingItem.title : ''; }
        { const _el = document.getElementById('secCategoryInput'); if (_el) _el.value = existingItem ? existingItem.category : 'Executive'; }
        { const _el = document.getElementById('secDateInput'); if (_el) _el.value = existingItem ? existingItem.record_date : today; }
        { const _el = document.getElementById('secRelatedInput'); if (_el) _el.value = existingItem ? (existingItem.related_meeting || '') : ''; }
        { const _el = document.getElementById('secFormatInput'); if (_el) _el.value = existingItem ? (existingItem.doc_format || 'Digital Record') : 'Digital Record'; }
        { const _el = document.getElementById('secUrlInput'); if (_el) _el.value = existingItem ? (existingItem.resource_url || '') : ''; }
        { const _el = document.getElementById('secBodyInput'); if (_el) _el.value = existingItem ? existingItem.body_content : ''; }
        { const _el = document.getElementById('secOutcomesInput'); if (_el) _el.value = existingItem ? (existingItem.outcomes_text || '') : ''; }

        { const _el = document.getElementById('secEditorModal'); if (_el) _el.style.display = 'flex'; }
    }

    function openDocumentPreview(itemId) {
        const item = secState.records.find(i => String(i.id) === String(itemId));
        if (!item) return;

        { const _el = document.getElementById('secPreviewRefBadge'); if (_el) _el.innerText = item.ref_number; }
        document.getElementById('secDocPreviewBody').innerHTML = `
            <div class="sec-sheet-letterhead">
                <div style="display:flex; align-items:center; gap:12px;">
                    <img src="/images/mocusma-logo.png" alt="MoCUSMA" style="width:48px; height:48px; border-radius:50%; border:2px solid #0f3d2e;">
                    <div>
                        <strong style="font-size:1.05rem; color:#0f3d2e; display:block;">MoCUSMA — OFFICE OF THE GENERAL SECRETARY</strong>
                        <small style="color:#475569;">Moshi Co-operative University Students’ Managers & Accountants</small>
                    </div>
                </div>
                <div style="text-align:right;">
                    <strong style="color:#059669; font-size:0.9rem;">${item.ref_number}</strong><br>
                    <small style="color:#64748b;">Date: ${item.record_date}</small>
                </div>
            </div>
            <h2 style="font-size:1.35rem; color:#0f172a; margin-bottom:12px;">${item.title}</h2>
            <div class="sec-sheet-meta">
                <div><strong>Document Type:</strong> ${item.module_type.toUpperCase()}</div>
                <div><strong>Category:</strong> ${item.category}</div>
                ${item.related_meeting ? `<div><strong>Related Meeting:</strong> ${item.related_meeting}</div>` : ''}
                ${item.doc_format ? `<div><strong>Format:</strong> ${item.doc_format}</div>` : ''}
                <div><strong>Status:</strong> ${item.approval_status || 'Draft'} (v${item.version_num || 1}.0)</div>
                <div><strong>Recorded By:</strong> ${item.author_name || 'General Secretary'}</div>
            </div>
            <div class="sec-sheet-body">${item.body_content}</div>
            ${item.outcomes_text ? `
                <div class="sec-sheet-outcomes">
                    <strong style="display:block; margin-bottom:4px; text-transform:uppercase; font-size:0.78rem;">Documented Outcomes & Resolutions</strong>
                    ${item.outcomes_text}
                </div>
            ` : ''}
            ${item.resource_url ? `
                <div style="margin-top:18px; padding-top:12px; border-top:1px solid #cbd5e1;">
                    <a href="${item.resource_url}" target="_blank" rel="noopener" style="display:inline-block; background:#0f3d2e; color:#ffffff; padding:8px 16px; border-radius:8px; text-decoration:none; font-weight:700; font-size:0.85rem;">Access Attached File / External Document ↗</a>
                </div>
            ` : ''}
        `;
        { const _el = document.getElementById('secDocPreviewModal'); if (_el) _el.style.display = 'flex'; }
    }

    async function openAttendanceModal(meetingId, meetingTitle) {
        { const _el = document.getElementById('attModalTitle'); if (_el) _el.innerText = `Attendance Register — ${meetingTitle}`; }
        { const _el = document.getElementById('attMeetingId'); if (_el) _el.value = meetingId; }
        { const _el = document.getElementById('attFormMsg'); if (_el) _el.innerText = ''; }
        { const _el = document.getElementById('secAttendanceModal'); if (_el) _el.style.display = 'flex'; }

        const res = await fetch(`/api/secretary/attendance/${meetingId}`, {
            headers: { 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') }
        });
        if (!res.ok) return;
        const data = await res.json();
        const s = data.summary;
        document.getElementById('attQuorumBanner').innerHTML = `
            <strong>Quorum Status:</strong> ${s.quorumMet ? '<span style="color:#10b981;">QUORUM MET ✓</span>' : '<span style="color:#facc15;">BELOW QUORUM</span>'}
            (${s.present} Present / ${s.quorumRequired} Required out of ${s.totalActive} Active Members) •
            Absent: <strong>${s.absent}</strong> • Apologies: <strong>${s.apologies}</strong>
        `;
        document.getElementById('attRegisterList').innerHTML = data.records.length ? data.records.map(r => `
            <div class="user-row" style="display:flex; justify-content:space-between; font-size:0.84rem;">
                <div><strong>${r.member_name}</strong> ${r.membership_number ? `(${r.membership_number})` : ''} <small style="color:var(--text-muted);">${r.remarks ? '— ' + r.remarks : ''}</small></div>
                <span class="feat-cat-pill">${r.attendance_status}</span>
            </div>
        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No attendance entries recorded for this meeting yet.</p>';
    }

    // Single Unified Click Handler
    document.addEventListener('click', async (e) => {
        // 1. Toggle Sidebar
        if (e.target.closest('#btnUniversalSidebarToggle, #btnToggleSidebar')) {
            e.preventDefault();
            toggleSidebar();
            return;
        }

        // 2. Sidebar Link or Overview Card Navigation
        const navBtn = e.target.closest('.sec-suite-nav, .sec-jump-card, .sec-jump-btn');
        if (navBtn) {
            const viewKey = navBtn.getAttribute('data-sec-view');
            if (navBtn.closest('#mocusmaSidebar')) hideSidebar();
            if (viewKey) switchToSubmodule(viewKey, true);
            return;
        }

        // 3. Auto-hide sidebar on any other sidebar link
        if (e.target.closest('#mocusmaSidebar .sidebar-link')) {
            hideSidebar();
        }

        // 4. Primary "+ New / + Create / + Schedule / + Log / + Register" Button
        const primaryAddBtn = e.target.closest('#btnOpenSecPrimaryAction');
        if (primaryAddBtn) {
            e.preventDefault();
            const modKey = primaryAddBtn.getAttribute('data-create-for') || secState.activeView || 'record';
            openCreateOrEditModal(modKey, null);
            return;
        }

        // 5. Back to Dashboard Overview
        if (e.target.id === 'btnSecBackDashboard') {
            switchToSubmodule('dashboard', true);
            return;
        }

        // 6. Document Preview & Edit
        const viewDocBtn = e.target.closest('.sec-view-doc-btn');
        if (viewDocBtn) {
            openDocumentPreview(viewDocBtn.getAttribute('data-sec-id'));
            return;
        }

        const editDocBtn = e.target.closest('.sec-edit-doc-btn');
        if (editDocBtn) {
            const item = secState.records.find(i => String(i.id) === String(editDocBtn.getAttribute('data-sec-id')));
            if (item) openCreateOrEditModal(item.module_type, item);
            return;
        }

        if (e.target.id === 'btnPrintSecDoc') {
            window.print();
            return;
        }

        // 7. Attendance & Approvals
        const attBtn = e.target.closest('.open-att-reg-btn');
        if (attBtn) {
            openAttendanceModal(attBtn.getAttribute('data-mtg-id'), attBtn.getAttribute('data-mtg-title'));
            return;
        }

        const appBtn = e.target.closest('.approve-sec-doc-btn');
        if (appBtn) {
            const docId = appBtn.getAttribute('data-doc-id');
            await fetch(`/api/secretary/items/${docId}/approve`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
                body: JSON.stringify({ approval_status: 'Approved' })
            });
            loadSecretariatData();
            return;
        }

        if (e.target.id === 'secQuickProfileBtn') {
            document.getElementById('btnOpenProfile')?.click();
            return;
        }

        if (e.target.id === 'secSidebarLogoutBtn') {
            document.getElementById('btnLogout')?.click();
        }
    });

    document.addEventListener('change', async (e) => {
        if (e.target.classList.contains('quick-action-status-sel')) {
            const actId = e.target.getAttribute('data-act-id');
            await fetch(`/api/secretary/actions/${actId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
                body: JSON.stringify({ status: e.target.value })
            });
            loadSecretariatData();
        }
    });

    document.addEventListener('input', (e) => {
        if (e.target.id === 'secSearchInput' && secState.activeView !== 'dashboard') {
            renderSubmoduleRows(secState.activeView);
        }
    });

    // Form Submissions for Record/Agenda/Minutes/Resolution/Document + Meetings/Attendance/Actions/Correspondence
    document.addEventListener('submit', async (e) => {
        const headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
        };

        if (e.target.id === 'secRecordForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const editId = document.getElementById('secEditId').value;
            const msg = document.getElementById('secFormMsg');
            const url = editId ? `/api/secretary/items/${editId}` : '/api/secretary/items';
            const method = editId ? 'PUT' : 'POST';

            const res = await fetch(url, {
                method, headers,
                body: JSON.stringify({
                    module_type: document.getElementById('secModuleType').value,
                    title: document.getElementById('secTitleInput').value,
                    category: document.getElementById('secCategoryInput').value,
                    record_date: document.getElementById('secDateInput').value,
                    related_meeting: document.getElementById('secRelatedInput').value,
                    doc_format: document.getElementById('secFormatInput').value,
                    resource_url: document.getElementById('secUrlInput').value,
                    body_content: document.getElementById('secBodyInput').value,
                    outcomes_text: document.getElementById('secOutcomesInput').value
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? `Saved successfully (${data.ref_number})!` : (data.error || 'Failed to save.');
            }
            if (res.ok) {
                setTimeout(() => {
                    { const _el = document.getElementById('secEditorModal'); if (_el) _el.style.display = 'none'; }
                    loadSecretariatData();
                }, 400);
            }
        } else if (e.target.id === 'secMeetingForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const res = await fetch('/api/secretary/meetings', {
                method: 'POST', headers,
                body: JSON.stringify({
                    title: document.getElementById('mtgTitle').value,
                    meeting_type: document.getElementById('mtgType').value,
                    meeting_date: document.getElementById('mtgDate').value,
                    meeting_time: document.getElementById('mtgTime').value,
                    venue: document.getElementById('mtgVenue').value,
                    status: document.getElementById('mtgStatus').value,
                    invitations: document.getElementById('mtgInvites').value,
                    agenda_summary: document.getElementById('mtgAgenda').value,
                    attachment_url: document.getElementById('mtgAttachment').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('mtgFormMsg'); if (_el) _el.innerText = res.ok ? `Meeting scheduled (${data.meeting_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('secMeetingModal'); if (_el) _el.style.display = 'none'; } loadSecretariatData(); }, 400);
            }
        } else if (e.target.id === 'secAttendanceForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const mtgId = document.getElementById('attMeetingId').value;
            const res = await fetch('/api/secretary/attendance', {
                method: 'POST', headers,
                body: JSON.stringify({
                    meeting_id: mtgId,
                    member_name: document.getElementById('attMemberName').value,
                    membership_number: document.getElementById('attMemberId').value,
                    attendance_status: document.getElementById('attStatus').value,
                    remarks: document.getElementById('attRemarks').value
                })
            });
            if (res.ok) {
                e.target.reset();
                { const _el = document.getElementById('attMeetingId'); if (_el) _el.value = mtgId; }
                openAttendanceModal(mtgId, document.getElementById('attModalTitle').innerText.replace('Attendance Register — ', ''));
            }
        } else if (e.target.id === 'secActionForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const res = await fetch('/api/secretary/actions', {
                method: 'POST', headers,
                body: JSON.stringify({
                    resolution_ref: document.getElementById('actResRef').value,
                    action_title: document.getElementById('actTitle').value,
                    responsible_person: document.getElementById('actPerson').value,
                    due_date: document.getElementById('actDueDate').value,
                    status: document.getElementById('actStatus').value,
                    remarks: document.getElementById('actRemarks').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('actFormMsg'); if (_el) _el.innerText = res.ok ? `Action logged (${data.action_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('secActionModal'); if (_el) _el.style.display = 'none'; } loadSecretariatData(); }, 400);
            }
        } else if (e.target.id === 'secCorrespondenceForm') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const res = await fetch('/api/secretary/correspondence', {
                method: 'POST', headers,
                body: JSON.stringify({
                    direction: document.getElementById('corrDirection').value,
                    corr_date: document.getElementById('corrDate').value,
                    subject: document.getElementById('corrSubject').value,
                    sender: document.getElementById('corrSender').value,
                    recipient: document.getElementById('corrRecipient').value,
                    attachment_url: document.getElementById('corrAttachment').value,
                    notes: document.getElementById('corrNotes').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('corrFormMsg'); if (_el) _el.innerText = res.ok ? `Correspondence registered (${data.corr_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('secCorrespondenceModal'); if (_el) _el.style.display = 'none'; } loadSecretariatData(); }, 400);
            }
        }
    }, true);

    setInterval(ensureTopbarMenuBtn, 500);
    setTimeout(() => { ensureTopbarMenuBtn(); loadSecretariatData(); }, 180);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(() => { ensureTopbarMenuBtn(); loadSecretariatData(); }, 550));
})();



// =========================================================================
// SECRETARIAT REPORTS: INSTANT PRINT, PDF & EXCEL (.XLS) EXPORT ENGINE
// =========================================================================
(function initInstantSecretariatExports() {
    function buildReportMarkup(data) {
        const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        const meetings = data.meetings || [];
        const records = data.records || [];
        const resolutions = data.resolutions || [];
        const actions = data.actions || [];
        const corr = data.correspondence || [];

        return `
            <div style="font-family: Arial, sans-serif; color: #0f172a; padding: 20px; background: #ffffff;">
                <div style="border-bottom: 3px solid #0f3d2e; padding-bottom: 12px; margin-bottom: 18px;">
                    <h1 style="margin:0; font-size:20px; color:#0f3d2e;">MoCUSMA — OFFICE OF THE GENERAL SECRETARY</h1>
                    <p style="margin:4px 0 0; font-size:12px; color:#475569;">Moshi Co-operative University Students’ Managers & Accountants • Governance Report (${today})</p>
                </div>

                <table style="width:100%; border-collapse:collapse; margin-bottom:20px; font-size:12px;">
                    <tr style="background:#0f3d2e; color:#ffffff;">
                        <th style="padding:8px; border:1px solid #cbd5e1;">Scheduled Meetings</th>
                        <th style="padding:8px; border:1px solid #cbd5e1;">Official Records & Docs</th>
                        <th style="padding:8px; border:1px solid #cbd5e1;">Recorded Resolutions</th>
                        <th style="padding:8px; border:1px solid #cbd5e1;">Tracked Actions</th>
                        <th style="padding:8px; border:1px solid #cbd5e1;">Correspondence</th>
                    </tr>
                    <tr style="text-align:center; font-weight:bold; font-size:15px;">
                        <td style="padding:10px; border:1px solid #cbd5e1;">${meetings.length}</td>
                        <td style="padding:10px; border:1px solid #cbd5e1;">${records.length}</td>
                        <td style="padding:10px; border:1px solid #cbd5e1;">${resolutions.length}</td>
                        <td style="padding:10px; border:1px solid #cbd5e1;">${actions.length}</td>
                        <td style="padding:10px; border:1px solid #cbd5e1;">${corr.length}</td>
                    </tr>
                </table>

                <h3 style="color:#0f3d2e; border-bottom:1px solid #10b981; padding-bottom:4px; font-size:14px;">1. Meetings Schedule</h3>
                <table style="width:100%; border-collapse:collapse; margin-bottom:16px; font-size:11px;">
                    <thead><tr style="background:#f1f5f9;"><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Ref</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Title</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Date & Time</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Venue</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Status</th></tr></thead>
                    <tbody>
                        ${meetings.length ? meetings.map(m => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${m.meeting_ref}</td><td style="padding:6px; border:1px solid #cbd5e1;">${m.title}</td><td style="padding:6px; border:1px solid #cbd5e1;">${m.meeting_date} (${m.meeting_time})</td><td style="padding:6px; border:1px solid #cbd5e1;">${m.venue}</td><td style="padding:6px; border:1px solid #cbd5e1;">${m.status}</td></tr>`).join('') : '<tr><td colspan="5" style="padding:6px; border:1px solid #cbd5e1;">No meetings recorded.</td></tr>'}
                    </tbody>
                </table>

                <h3 style="color:#0f3d2e; border-bottom:1px solid #10b981; padding-bottom:4px; font-size:14px;">2. Official Records, Agendas, Minutes & Documents</h3>
                <table style="width:100%; border-collapse:collapse; margin-bottom:16px; font-size:11px;">
                    <thead><tr style="background:#f1f5f9;"><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Ref</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Type</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Title</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Category</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Date</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Approval</th></tr></thead>
                    <tbody>
                        ${records.length ? records.map(r => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${r.ref_number}</td><td style="padding:6px; border:1px solid #cbd5e1;">${r.module_type.toUpperCase()}</td><td style="padding:6px; border:1px solid #cbd5e1;">${r.title}</td><td style="padding:6px; border:1px solid #cbd5e1;">${r.category}</td><td style="padding:6px; border:1px solid #cbd5e1;">${r.record_date}</td><td style="padding:6px; border:1px solid #cbd5e1;">${r.approval_status || 'Draft'} (v${r.version_num || 1})</td></tr>`).join('') : '<tr><td colspan="6" style="padding:6px; border:1px solid #cbd5e1;">No records stored.</td></tr>'}
                    </tbody>
                </table>

                <h3 style="color:#0f3d2e; border-bottom:1px solid #10b981; padding-bottom:4px; font-size:14px;">3. Resolution & Action Tracker</h3>
                <table style="width:100%; border-collapse:collapse; margin-bottom:16px; font-size:11px;">
                    <thead><tr style="background:#f1f5f9;"><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Action Ref</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Resolution</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Action Item</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Responsible Person</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Due Date</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Status</th></tr></thead>
                    <tbody>
                        ${actions.length ? actions.map(a => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${a.action_ref}</td><td style="padding:6px; border:1px solid #cbd5e1;">${a.resolution_ref}</td><td style="padding:6px; border:1px solid #cbd5e1;">${a.action_title}</td><td style="padding:6px; border:1px solid #cbd5e1;">${a.responsible_person}</td><td style="padding:6px; border:1px solid #cbd5e1;">${a.due_date}</td><td style="padding:6px; border:1px solid #cbd5e1;">${a.status}</td></tr>`).join('') : '<tr><td colspan="6" style="padding:6px; border:1px solid #cbd5e1;">No follow-up actions logged.</td></tr>'}
                    </tbody>
                </table>

                <h3 style="color:#0f3d2e; border-bottom:1px solid #10b981; padding-bottom:4px; font-size:14px;">4. Official Correspondence Register</h3>
                <table style="width:100%; border-collapse:collapse; font-size:11px;">
                    <thead><tr style="background:#f1f5f9;"><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Ref</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Direction</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Subject</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Sender</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Recipient</th><th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">Date</th></tr></thead>
                    <tbody>
                        ${corr.length ? corr.map(c => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${c.corr_ref}</td><td style="padding:6px; border:1px solid #cbd5e1;">${c.direction}</td><td style="padding:6px; border:1px solid #cbd5e1;">${c.subject}</td><td style="padding:6px; border:1px solid #cbd5e1;">${c.sender}</td><td style="padding:6px; border:1px solid #cbd5e1;">${c.recipient}</td><td style="padding:6px; border:1px solid #cbd5e1;">${c.corr_date}</td></tr>`).join('') : '<tr><td colspan="6" style="padding:6px; border:1px solid #cbd5e1;">No correspondence entries.</td></tr>'}
                    </tbody>
                </table>
            </div>
        `;
    }

    async function getReportPayload() {
        const token = localStorage.getItem('mocusma_token');
        const res = await fetch('/api/secretary/full-dashboard', {
            headers: { 'Authorization': 'Bearer ' + token }
        });
        if (!res.ok) return { meetings: [], records: [], resolutions: [], actions: [], correspondence: [] };
        return await res.json();
    }

    function printViaHiddenIframe(htmlMarkup) {
        let frame = document.getElementById('mocusmaHiddenPrintFrame');
        if (!frame) {
            frame = document.createElement('iframe');
            frame.id = 'mocusmaHiddenPrintFrame';
            frame.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0; visibility:hidden;';
            document.body.appendChild(frame);
        }
        const doc = frame.contentWindow.document;
        const isoDate = new Date().toISOString().slice(0, 10);
        doc.open();
        doc.write(`<!DOCTYPE html><html><head><title>MoCUSMA_Secretariat_Report_${isoDate}</title><style>@page{size:A4;margin:14mm;}body{margin:0;background:#fff;}</style></head><body>${htmlMarkup}</body></html>`);
        doc.close();
        setTimeout(() => {
            frame.contentWindow.focus();
            frame.contentWindow.print();
        }, 200);
    }

    function triggerExcelDownload(htmlMarkup) {
        const isoDate = new Date().toISOString().slice(0, 10);
        const excelDoc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://w3.org"><head><meta charset="UTF-8"></head><body>${htmlMarkup}</body></html>`;
        const blob = new Blob(['\ufeff', excelDoc], { type: 'application/vnd.ms-excel;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `MoCUSMA_Secretariat_Report_${isoDate}.xls`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    function syncReportsToolbarVisibility() {
        const titleEl = document.getElementById('secActiveModuleTitle');
        const container = document.getElementById('secRecordsTableContainer');
        if (!titleEl || !container) return;

        const isReports = titleEl.innerText.includes('Secretariat Governance Reports');
        let bar = document.getElementById('secMultiExportBar');

        if (isReports) {
            if (!bar) {
                bar = document.createElement('div');
                bar.id = 'secMultiExportBar';
                bar.style.cssText = 'display:flex; flex-wrap:wrap; gap:10px; margin-bottom:16px; padding:14px; background:rgba(15,61,46,0.28); border:1px solid rgba(16,185,129,0.35); border-radius:14px; align-items:center; justify-content:space-between;';
                bar.innerHTML = `
                    <div>
                        <strong style="color:var(--emerald-bright); font-size:0.92rem; display:block;">Export & Print Secretariat Report</strong>
                        <small style="color:var(--text-muted); font-size:0.78rem;">Select Print, Save as PDF, or Download Excel (.XLS)</small>
                    </div>
                    <div style="display:flex; flex-wrap:wrap; gap:8px;">
                        <button type="button" id="btnSecPrintDirect" class="btn-outline" style="min-height:38px; padding:6px 14px; font-size:0.82rem; border-color:var(--emerald); color:#fff;">Print Report</button>
                        <button type="button" id="btnSecExportPdf" class="btn" style="min-height:38px; padding:6px 14px; font-size:0.82rem; background:#2563eb; color:#fff;">Export PDF</button>
                        <button type="button" id="btnSecExportExcel" class="btn" style="min-height:38px; padding:6px 14px; font-size:0.82rem;">Export Excel (.XLS)</button>
                    </div>
                `;
                container.parentNode.insertBefore(bar, container);
            }
            bar.style.display = 'flex';
        } else if (bar) {
            bar.style.display = 'none';
        }
    }

    document.addEventListener('click', async (e) => {
        if (e.target.closest('[data-sec-view]')) {
            setTimeout(syncReportsToolbarVisibility, 60);
        }

        const btnPrint = e.target.closest('#btnSecPrintDirect');
        const btnPdf = e.target.closest('#btnSecExportPdf');
        const btnExcel = e.target.closest('#btnSecExportExcel');
        const btnHeaderExport = e.target.closest('#btnOpenSecPrimaryAction');

        if (btnPrint || btnPdf || (btnHeaderExport && btnHeaderExport.innerText.includes('Export'))) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const payload = await getReportPayload();
            printViaHiddenIframe(buildReportMarkup(payload));
            return;
        }

        if (btnExcel) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const payload = await getReportPayload();
            triggerExcelDownload(buildReportMarkup(payload));
            return;
        }
    }, true);

    setInterval(syncReportsToolbarVisibility, 400);
})();



// =========================================================================
// TREASURER FINANCIAL MANAGEMENT PANEL CONTROLLER (SEPARATION OF DUTIES)
// =========================================================================
(function initTreasurerFinancialPanel() {
    let trState = {
        cards: {},
        monthlySeries: [],
        transactions: [],
        budgets: [],
        documents: [],
        activeView: 'overview'
    };

    function formatTzs(val) {
        return 'TZS ' + Number(val || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    function getTxStatusBadge(status) {
        const s = (status || 'Pending').toLowerCase();
        if (s === 'approved') return '<span class="wf-status-pill st-resolved"><i class="st-dot"></i> Approved</span>';
        if (s === 'paid') return '<span class="wf-status-pill st-submitted"><i class="st-dot"></i> Paid</span>';
        if (s === 'rejected') return '<span class="wf-status-pill" style="background:rgba(239,68,68,0.14); border-color:rgba(239,68,68,0.45); color:#f87171;"><i class="st-dot" style="background:#ef4444;"></i> Rejected</span>';
        return '<span class="wf-status-pill st-review"><i class="st-dot"></i> Pending</span>';
    }

    function renderTreasurerSidebar() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('dynamicSidebarNav');
        if (!token || role !== 'Treasurer' || !nav) return;

        const ico = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>';
        const dashIco = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';

        nav.innerHTML = `
            <div class="sidebar-group-label">DASHBOARD</div>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'overview' ? 'active' : ''}" data-tr-view="overview"><span class="nav-ico">${dashIco}</span><span class="nav-label">Financial Overview</span></button>

            <div class="sidebar-group-label">FINANCIAL MANAGEMENT</div>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'income' ? 'active' : ''}" data-tr-view="income"><span class="nav-ico">${ico}</span><span class="nav-label">Income Records</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'expenditure' ? 'active' : ''}" data-tr-view="expenditure"><span class="nav-ico">${ico}</span><span class="nav-label">Expenditure Records</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'transactions' ? 'active' : ''}" data-tr-view="transactions"><span class="nav-ico">${ico}</span><span class="nav-label">Financial Transactions</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'history' ? 'active' : ''}" data-tr-view="history"><span class="nav-ico">${ico}</span><span class="nav-label">Transaction History</span></button>

            <div class="sidebar-group-label">BUDGET MANAGEMENT</div>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'budgets' ? 'active' : ''}" data-tr-view="budgets"><span class="nav-ico">${ico}</span><span class="nav-label">Budget Requests</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'budget-review' ? 'active' : ''}" data-tr-view="budget-review"><span class="nav-ico">${ico}</span><span class="nav-label">Review Budget Requests</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'approved-budgets' ? 'active' : ''}" data-tr-view="approved-budgets"><span class="nav-ico">${ico}</span><span class="nav-label">Approved Budgets</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'budget-vs-actual' ? 'active' : ''}" data-tr-view="budget-vs-actual"><span class="nav-ico">${ico}</span><span class="nav-label">Budget vs Actual</span></button>

            <div class="sidebar-group-label">FINANCIAL REPORTS</div>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'reports' ? 'active' : ''}" data-tr-view="reports"><span class="nav-ico">${ico}</span><span class="nav-label">Generate Financial Reports</span></button>

            <div class="sidebar-group-label">RECORDS & DOCUMENTS</div>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'receipts' ? 'active' : ''}" data-tr-view="receipts"><span class="nav-ico">${ico}</span><span class="nav-label">Receipts & Invoices</span></button>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'archive' ? 'active' : ''}" data-tr-view="archive"><span class="nav-ico">${ico}</span><span class="nav-label">Financial Records Archive</span></button>

            <div class="sidebar-group-label">ACCOUNT</div>
            <button type="button" class="sidebar-link tr-side-nav ${trState.activeView === 'notifications' ? 'active' : ''}" data-tr-view="notifications"><span class="nav-ico">${ico}</span><span class="nav-label">Notifications</span></button>
            <button type="button" class="sidebar-link" data-type="profile"><span class="nav-ico">${ico}</span><span class="nav-label">Account Settings</span></button>
            <button type="button" id="trSidebarLogoutBtn" class="sidebar-link"><span class="nav-ico">${ico}</span><span class="nav-label">Logout</span></button>
        `;
    }

    async function loadTreasurerDashboard() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const name = localStorage.getItem('mocusma_name') || 'Treasurer';
        const trPanel = document.getElementById('treasurerWorkspace');

        if (!trPanel) return;
        if (!token || role !== 'Treasurer') {
            trPanel.style.display = 'none';
            return;
        }

        trPanel.style.display = 'flex';
        const genericMatrix = document.getElementById('roleMatrixSection');
        const secPanel = document.getElementById('generalSecretaryWorkspace');
        const wfPanel = document.getElementById('welfareWorkspaceSection');
        if (genericMatrix) genericMatrix.style.display = 'none';
        if (secPanel) secPanel.style.display = 'none';
        if (wfPanel) wfPanel.style.display = 'none';

        { const _el = document.getElementById('trWelcomeTitle'); if (_el) _el.innerText = `Welcome, ${name}`; }
        renderTreasurerSidebar();

        try {
            const res = await fetch('/api/treasurer/dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            trState.cards = data.cards || {};
            trState.monthlySeries = data.monthlySeries || [];
            trState.transactions = data.transactions || [];
            trState.budgets = data.budgets || [];
            trState.documents = data.documents || [];

            { const _el = document.getElementById('trCardIncome'); if (_el) _el.innerText = formatTzs(trState.cards.totalIncome); }
            { const _el = document.getElementById('trCardExpense'); if (_el) _el.innerText = formatTzs(trState.cards.totalExpenditure); }
            { const _el = document.getElementById('trCardBalance'); if (_el) _el.innerText = formatTzs(trState.cards.availableBalance); }
            { const _el = document.getElementById('trCardPendingBudgets'); if (_el) _el.innerText = trState.cards.pendingBudgets || 0; }
            { const _el = document.getElementById('trCardPendingTx'); if (_el) _el.innerText = trState.cards.pendingTransactions || 0; }
            { const _el = document.getElementById('trCardApprovedBudgets'); if (_el) _el.innerText = formatTzs(trState.cards.approvedBudgetsTotal); }
            { const _el = document.getElementById('trNotifBadge'); if (_el) _el.innerText = (trState.cards.pendingBudgets || 0) + (trState.cards.pendingTransactions || 0); }

            renderOverviewChartsAndTable();
            if (trState.activeView !== 'overview') {
                switchTreasurerView(trState.activeView, false);
            }
        } catch (e) {}
    }

    function renderOverviewChartsAndTable() {
        const chartEl = document.getElementById('trIncomeExpenseChart');
        if (chartEl) {
            if (trState.monthlySeries.length === 0) {
                chartEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem;">No monthly transactions recorded yet.</p>';
            } else {
                const maxVal = Math.max(...trState.monthlySeries.flatMap(m => [m.income, m.expense]), 1);
                chartEl.innerHTML = trState.monthlySeries.map(m => {
                    const incPct = Math.round((m.income / maxVal) * 100);
                    const expPct = Math.round((m.expense / maxVal) * 100);
                    return `
                        <div style="margin-bottom:10px;">
                            <div style="display:flex; justify-content:space-between; font-size:0.78rem; margin-bottom:4px;">
                                <strong>${m.month}</strong>
                                <span><span style="color:#34d399;">In: ${formatTzs(m.income)}</span> • <span style="color:#f87171;">Out: ${formatTzs(m.expense)}</span></span>
                            </div>
                            <div style="display:flex; flex-direction:column; gap:4px;">
                                <div class="bar-track" style="height:7px;"><div class="bar-fill" style="width:${incPct}%; background:#10b981;"></div></div>
                                <div class="bar-track" style="height:7px;"><div class="bar-fill" style="width:${expPct}%; background:#ef4444;"></div></div>
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }

        const bvaEl = document.getElementById('trBudgetVsActualBox');
        if (bvaEl) {
            const approvedTotal = trState.cards.approvedBudgetsTotal || 0;
            const actualSpend = trState.cards.totalExpenditure || 0;
            const remaining = Math.max(approvedTotal - actualSpend, 0);
            const utilPct = approvedTotal > 0 ? Math.min(100, Math.round((actualSpend / approvedTotal) * 100)) : 0;

            bvaEl.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px; margin-bottom:14px; text-align:center;">
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Approved Budget</small><strong style="color:#34d399; font-size:0.86rem;">${formatTzs(approvedTotal)}</strong></div>
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Actual Spend</small><strong style="color:#f87171; font-size:0.86rem;">${formatTzs(actualSpend)}</strong></div>
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Remaining</small><strong style="color:#60a5fa; font-size:0.86rem;">${formatTzs(remaining)}</strong></div>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:0.8rem; margin-bottom:6px;">
                    <span>Budget Utilization Rate</span><strong>${utilPct}%</strong>
                </div>
                <div class="bar-track" style="height:12px;"><div class="bar-fill" style="width:${utilPct}%; background:${utilPct > 90 ? '#ef4444' : '#10b981'};"></div></div>
            `;
        }

        const recentEl = document.getElementById('trRecentTransactionsTable');
        if (recentEl) {
            const rows = trState.transactions.slice(0, 8);
            recentEl.innerHTML = rows.length ? renderTxTableHtml(rows) : '<p style="color:var(--text-muted); padding:12px;">No financial transactions recorded yet.</p>';
        }
    }

    function renderTxTableHtml(rows) {
        return `
            <table class="wf-mgmt-table">
                <thead>
                    <tr>
                        <th>Transaction ID</th>
                        <th>Date</th>
                        <th>Description</th>
                        <th>Type</th>
                        <th>Amount</th>
                        <th>Status</th>
                        <th>Action</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.map(t => `
                        <tr>
                            <td data-label="Transaction ID"><strong style="color:var(--emerald-bright);">${t.tx_ref || ('TX-' + t.id)}</strong></td>
                            <td data-label="Date">${t.tx_date || ''}</td>
                            <td data-label="Description"><strong>${t.description}</strong><br><small style="color:var(--text-muted);">${t.category || 'General'} • ${t.department_activity || ''}</small></td>
                            <td data-label="Type"><span class="feat-cat-pill" style="${t.type === 'Expense' ? 'color:#f87171; border-color:rgba(239,68,68,0.4);' : ''}">${t.type}</span></td>
                            <td data-label="Amount"><strong>${formatTzs(t.amount)}</strong></td>
                            <td data-label="Status">${getTxStatusBadge(t.status)}</td>
                            <td data-label="Action">
                                ${t.type === 'Expense' && t.status === 'Approved'
                                    ? `<button type="button" class="btn tr-mark-paid-btn" data-tx-id="${t.id}" style="min-height:32px; padding:4px 10px; font-size:0.78rem;">Mark Paid</button>`
                                    : (t.supporting_doc_url ? `<a href="${t.supporting_doc_url}" target="_blank" style="color:var(--emerald); font-size:0.8rem; font-weight:700;">Receipt ↗</a>` : '<span style="color:var(--text-muted); font-size:0.78rem;">Recorded</span>')
                                }
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }

    function switchTreasurerView(viewKey, shouldScroll = true) {
        trState.activeView = viewKey;
        const ovEl = document.getElementById('trOverviewSection');
        const subEl = document.getElementById('trSubmoduleCard');

        document.querySelectorAll('.tr-side-nav').forEach(b => b.classList.toggle('active', b.getAttribute('data-tr-view') === viewKey));

        if (viewKey === 'overview') {
            if (ovEl) ovEl.style.display = 'flex';
            if (subEl) subEl.style.display = 'none';
            if (shouldScroll) document.getElementById('treasurerWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        if (ovEl) ovEl.style.display = 'none';
        if (subEl) subEl.style.display = 'block';

        const metaMap = {
            income: ['FINANCIAL MANAGEMENT', 'Income Records', 'Traceable register of all funds received by MoCUSMA.', '+ Record Income'],
            expenditure: ['FINANCIAL MANAGEMENT', 'Expenditure Records', 'Traceable expenditure register with initiator, approver, and supporting evidence.', '+ Record Expenditure'],
            transactions: ['FINANCIAL MANAGEMENT', 'Financial Transactions', 'All Pending, Approved, Rejected, and Paid transactions.', '+ New Transaction'],
            history: ['FINANCIAL MANAGEMENT', 'Complete Transaction History', 'Full chronological financial ledger and audit trail.', '+ New Transaction'],
            budgets: ['BUDGET MANAGEMENT', 'Departmental Budget Requests', 'All submitted departmental and ministry budget proposals.', '+ Record Income'],
            'budget-review': ['BUDGET MANAGEMENT', 'Review Budget Requests', 'Examine requested amounts against approved allocations and forward for Presidential approval.', '+ Record Income'],
            'approved-budgets': ['BUDGET MANAGEMENT', 'Approved Budgets', 'Authorized departmental budget allocations.', '+ Record Income'],
            'budget-vs-actual': ['BUDGET MANAGEMENT', 'Budget vs Actual Expenditure', 'Comparison of approved departmental budgets against actual expenditures.', '+ Record Expenditure'],
            reports: ['FINANCIAL REPORTS', 'Generate Financial Reports (PDF & Excel)', 'Generate and export all 9 official MoCUSMA financial reports.', 'Export Excel (.XLS)'],
            receipts: ['RECORDS & DOCUMENTS', 'Receipts, Invoices & Supporting Documents', 'Verified financial vouchers, receipts, and supplier invoices.', '+ Archive Receipt / Invoice'],
            archive: ['RECORDS & DOCUMENTS', 'Financial Records Archive', 'Complete archive of financial documents and historical vouchers.', '+ Archive Document'],
            notifications: ['ACCOUNT', 'Treasury Notifications & Pending Actions', 'Items awaiting Treasurer review or payment processing.', '+ New Transaction']
        };

        const m = metaMap[viewKey] || metaMap.transactions;
        { const _el = document.getElementById('trSubKicker'); if (_el) _el.innerText = m[0]; }
        { const _el = document.getElementById('trSubTitle'); if (_el) _el.innerText = m[1]; }
        { const _el = document.getElementById('trSubSubtitle'); if (_el) _el.innerText = m[2]; }
        const actBtn = document.getElementById('btnTrPrimaryAction');
        actBtn.innerText = m[3];
        actBtn.setAttribute('data-tr-action', viewKey);

        renderTreasurerSubmoduleContent(viewKey);
        if (shouldScroll) setTimeout(() => subEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    function renderTreasurerSubmoduleContent(viewKey) {
        const box = document.getElementById('trSubmoduleContent');
        if (!box) return;
        const q = (document.getElementById('trSearchInput')?.value || '').toLowerCase().trim();

        if (viewKey === 'income') {
            const list = trState.transactions.filter(t => t.type === 'Income' && (!q || t.description.toLowerCase().includes(q) || (t.tx_ref || '').toLowerCase().includes(q)));
            box.innerHTML = list.length ? renderTxTableHtml(list) : '<p style="color:var(--text-muted); padding:14px;">No income records found.</p>';
            return;
        }

        if (viewKey === 'expenditure') {
            const list = trState.transactions.filter(t => t.type === 'Expense' && (!q || t.description.toLowerCase().includes(q) || (t.tx_ref || '').toLowerCase().includes(q)));
            box.innerHTML = list.length ? renderTxTableHtml(list) : '<p style="color:var(--text-muted); padding:14px;">No expenditure records found.</p>';
            return;
        }

        if (viewKey === 'transactions' || viewKey === 'history') {
            const list = trState.transactions.filter(t => !q || t.description.toLowerCase().includes(q) || (t.tx_ref || '').toLowerCase().includes(q) || (t.status || '').toLowerCase().includes(q));
            box.innerHTML = list.length ? renderTxTableHtml(list) : '<p style="color:var(--text-muted); padding:14px;">No transactions match your search.</p>';
            return;
        }

        if (viewKey === 'budgets' || viewKey === 'budget-review' || viewKey === 'approved-budgets' || viewKey === 'budget-vs-actual') {
            let list = trState.budgets;
            if (viewKey === 'budget-review') list = list.filter(b => b.status === 'Pending Review');
            if (viewKey === 'approved-budgets' || viewKey === 'budget-vs-actual') list = list.filter(b => b.status === 'Approved');

            box.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Budget Ref</th><th>Department</th><th>Purpose</th><th>Requested</th><th>Approved</th><th>Status</th><th>Action</th></tr></thead>
                    <tbody>
                        ${list.map(b => `
                            <tr>
                                <td data-label="Budget Ref"><strong style="color:var(--emerald-bright);">${b.budget_ref}</strong></td>
                                <td data-label="Department"><strong>${b.department}</strong><br><small style="color:var(--text-muted);">By: ${b.requested_by}</small></td>
                                <td data-label="Purpose">${b.purpose}</td>
                                <td data-label="Requested">${formatTzs(b.requested_amount)}</td>
                                <td data-label="Approved">${formatTzs(b.approved_amount)}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${b.status}</span></td>
                                <td data-label="Action">
                                    <button type="button" class="btn-outline open-budget-review-btn" data-bdg-id="${b.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem; border-color:var(--emerald); color:var(--emerald);">Review Details</button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No budget requests in this category.</p>';
            return;
        }

        if (viewKey === 'reports') {
            const reportTypes = [
                '1. Income Report',
                '2. Expenditure Report',
                '3. Monthly Financial Report',
                '4. Semester Financial Report',
                '5. Annual Financial Report',
                '6. Departmental Financial Report',
                '7. Activity Financial Report',
                '8. Budget vs Actual Expenditure Report',
                '9. Contributions Report'
            ];
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px;">
                    ${reportTypes.map(rTitle => `
                        <div class="ng-panel" style="display:flex; flex-direction:column; justify-content:space-between; gap:10px;">
                            <strong style="color:var(--text-main); font-size:0.92rem;">${rTitle}</strong>
                            <div style="display:flex; gap:8px;">
                                <button type="button" class="btn-outline tr-export-report-btn" data-fmt="pdf" data-rname="${rTitle}" style="flex:1; min-height:34px; font-size:0.78rem; border-color:#3b82f6; color:#60a5fa;">PDF / Print</button>
                                <button type="button" class="btn tr-export-report-btn" data-fmt="excel" data-rname="${rTitle}" style="flex:1; min-height:34px; font-size:0.78rem;">Excel (.XLS)</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `;
            return;
        }

        if (viewKey === 'receipts' || viewKey === 'archive') {
            box.innerHTML = trState.documents.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Doc Ref</th><th>Type</th><th>Title</th><th>Related TX</th><th>Date</th><th>Uploaded By</th><th>File</th></tr></thead>
                    <tbody>
                        ${trState.documents.map(d => `
                            <tr>
                                <td data-label="Doc Ref"><strong style="color:var(--emerald-bright);">${d.doc_ref}</strong></td>
                                <td data-label="Type"><span class="feat-cat-pill">${d.doc_type}</span></td>
                                <td data-label="Title"><strong>${d.title}</strong></td>
                                <td data-label="Related TX">${d.related_tx_ref || '—'}</td>
                                <td data-label="Date">${d.doc_date}</td>
                                <td data-label="Uploaded By">${d.uploaded_by}</td>
                                <td data-label="File">${d.file_url ? `<a href="${d.file_url}" target="_blank" style="color:var(--emerald);">Open ↗</a>` : 'Stored'}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No receipts or invoices archived yet. Click <strong>+ Archive Receipt / Invoice</strong> above to add one.</p>';
            return;
        }

        if (viewKey === 'notifications') {
            const pendingB = trState.budgets.filter(b => b.status === 'Pending Review');
            const pendingT = trState.transactions.filter(t => t.status === 'Pending' || (t.type === 'Expense' && t.status === 'Approved'));
            box.innerHTML = `
                ${pendingB.map(b => `<div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">Budget Review</span> <strong>${b.budget_ref}</strong> from ${b.department} (${formatTzs(b.requested_amount)}) awaits Treasurer review.</div>`).join('')}
                ${pendingT.map(t => `<div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">Transaction</span> <strong>${t.tx_ref}</strong> (${t.description} — ${formatTzs(t.amount)}) is currently <strong>${t.status}</strong>.</div>`).join('')}
                ${(!pendingB.length && !pendingT.length) ? '<p style="color:var(--text-muted);">No pending financial notifications.</p>' : ''}
            `;
        }
    }

    function exportFinancialReport(reportTitle, format) {
        const htmlBody = `
            <div style="font-family:Arial,sans-serif; color:#0f172a; padding:20px; background:#fff;">
                <h2 style="color:#0f3d2e; border-bottom:2px solid #10b981; padding-bottom:6px;">MoCUSMA TREASURY — ${reportTitle.toUpperCase()}</h2>
                <p style="font-size:12px;">Generated on: ${new Date().toLocaleDateString('en-GB')} | Total Income: ${formatTzs(trState.cards.totalIncome)} | Total Expenditure: ${formatTzs(trState.cards.totalExpenditure)} | Available Balance: ${formatTzs(trState.cards.availableBalance)}</p>
                <table style="width:100%; border-collapse:collapse; font-size:11px; margin-top:14px;">
                    <thead><tr style="background:#0f3d2e; color:#fff;"><th style="padding:6px; border:1px solid #cbd5e1;">TX ID</th><th style="padding:6px; border:1px solid #cbd5e1;">Date</th><th style="padding:6px; border:1px solid #cbd5e1;">Type</th><th style="padding:6px; border:1px solid #cbd5e1;">Category</th><th style="padding:6px; border:1px solid #cbd5e1;">Department</th><th style="padding:6px; border:1px solid #cbd5e1;">Description</th><th style="padding:6px; border:1px solid #cbd5e1;">Amount (TZS)</th><th style="padding:6px; border:1px solid #cbd5e1;">Status</th></tr></thead>
                    <tbody>
                        ${trState.transactions.map(t => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${t.tx_ref || t.id}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.tx_date || ''}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.type}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.category || ''}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.department_activity || ''}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.description}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.amount}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.status}</td></tr>`).join('')}
                    </tbody>
                </table>
            </div>
        `;

        if (format === 'excel') {
            const blob = new Blob(['\ufeff', `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"></head><body>${htmlBody}</body></html>`], { type: 'application/vnd.ms-excel;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `MoCUSMA_${reportTitle.replace(/[^a-zA-Z0-9]/g, '_')}.xls`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } else {
            let frame = document.getElementById('mocusmaHiddenPrintFrame');
            if (!frame) {
                frame = document.createElement('iframe');
                frame.id = 'mocusmaHiddenPrintFrame';
                frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
                document.body.appendChild(frame);
            }
            const doc = frame.contentWindow.document;
            doc.open();
            doc.write(`<!DOCTYPE html><html><head><title>${reportTitle}</title></head><body>${htmlBody}</body></html>`);
            doc.close();
            setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); }, 200);
        }
    }

    document.addEventListener('click', async (e) => {
        const navBtn = e.target.closest('.tr-side-nav, .tr-nav-jump');
        if (navBtn) {
            const view = navBtn.getAttribute('data-tr-view');
            if (navBtn.closest('#mocusmaSidebar')) {
                document.body.classList.add('sidebar-hidden');
                document.getElementById('mocusmaSidebar')?.classList.remove('open');
                document.getElementById('sidebarBackdrop')?.classList.remove('show');
            }
            if (view) switchTreasurerView(view, true);
            return;
        }

        if (e.target.id === 'btnTrBackOverview') {
            switchTreasurerView('overview', true);
            return;
        }

        const txOpenBtn = e.target.closest('.tr-open-tx-modal');
        if (txOpenBtn) {
            const defType = txOpenBtn.getAttribute('data-tx-default') || 'Income';
            { const _el = document.getElementById('trTxType'); if (_el) _el.value = defType; }
            { const _el = document.getElementById('trTxDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
            { const _el = document.getElementById('trTxFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('trTransactionModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnTrPrimaryAction') {
            const act = e.target.getAttribute('data-tr-action');
            if (act === 'receipts' || act === 'archive') {
                { const _el = document.getElementById('trDocDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
                { const _el = document.getElementById('trDocFormMsg'); if (_el) _el.innerText = ''; }
                { const _el = document.getElementById('trDocArchiveModal'); if (_el) _el.style.display = 'flex'; }
            } else if (act === 'reports') {
                exportFinancialReport('Comprehensive Financial Report', 'excel');
            } else {
                { const _el = document.getElementById('trTxType'); if (_el) _el.value = act === 'expenditure' ? 'Expense' : 'Income'; }
                { const _el = document.getElementById('trTxDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
                { const _el = document.getElementById('trTxFormMsg'); if (_el) _el.innerText = ''; }
                { const _el = document.getElementById('trTransactionModal'); if (_el) _el.style.display = 'flex'; }
            }
            return;
        }

        const revBtn = e.target.closest('.open-budget-review-btn');
        if (revBtn) {
            const bdg = trState.budgets.find(b => String(b.id) === String(revBtn.getAttribute('data-bdg-id')));
            if (!bdg) return;
            { const _el = document.getElementById('trReviewBudgetId'); if (_el) _el.value = bdg.id; }
            { const _el = document.getElementById('trReviewComments'); if (_el) _el.value = bdg.treasurer_comments || ''; }
            { const _el = document.getElementById('trReviewMsg'); if (_el) _el.innerText = ''; }
            document.getElementById('trBudgetDetailSummary').innerHTML = `
                <div style="background:var(--input-bg); border:1px solid var(--border-color); border-radius:12px; padding:12px; font-size:0.84rem; line-height:1.55;">
                    <strong>Budget Ref:</strong> ${bdg.budget_ref} • <strong>Department:</strong> ${bdg.department}<br>
                    <strong>Requested Amount:</strong> <span style="color:#facc15;">${formatTzs(bdg.requested_amount)}</span> • <strong>Available Balance:</strong> <span style="color:#34d399;">${formatTzs(trState.cards.availableBalance)}</span><br>
                    <strong>Purpose:</strong> ${bdg.purpose}
                    ${bdg.description ? `<p style="margin-top:4px; color:var(--text-muted);">${bdg.description}</p>` : ''}
                </div>
            `;
            { const _el = document.getElementById('trBudgetReviewModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        const paidBtn = e.target.closest('.tr-mark-paid-btn');
        if (paidBtn) {
            const txId = paidBtn.getAttribute('data-tx-id');
            await fetch(`/api/treasurer/transactions/${txId}/status`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
                body: JSON.stringify({ status: 'Paid' })
            });
            loadTreasurerDashboard();
            return;
        }

        const repBtn = e.target.closest('.tr-export-report-btn');
        if (repBtn) {
            exportFinancialReport(repBtn.getAttribute('data-rname'), repBtn.getAttribute('data-fmt'));
            return;
        }

        if (e.target.id === 'trQuickProfileBtn') {
            document.getElementById('btnOpenProfile')?.click();
            return;
        }

        if (e.target.id === 'trSidebarLogoutBtn') {
            document.getElementById('btnLogout')?.click();
            return;
        }

        if (e.target.id === 'btnLogout') {
            const trPanel = document.getElementById('treasurerWorkspace');
            if (trPanel) trPanel.style.display = 'none';
        }
    });

    document.addEventListener('submit', async (e) => {
        const headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
        };

        if (e.target.id === 'trFullTransactionForm') {
            e.preventDefault();
            const res = await fetch('/api/treasurer/transactions', {
                method: 'POST', headers,
                body: JSON.stringify({
                    type: document.getElementById('trTxType').value,
                    tx_date: document.getElementById('trTxDate').value,
                    category: document.getElementById('trTxCategory').value,
                    amount: document.getElementById('trTxAmount').value,
                    department_activity: document.getElementById('trTxDept').value,
                    source_or_payee: document.getElementById('trTxSource').value,
                    initiated_by: document.getElementById('trTxInitiator').value,
                    supporting_doc_url: document.getElementById('trTxDocUrl').value,
                    description: document.getElementById('trTxDesc').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('trTxFormMsg'); if (_el) _el.innerText = res.ok ? `Recorded (${data.tx_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('trTransactionModal'); if (_el) _el.style.display = 'none'; } loadTreasurerDashboard(); }, 400);
            }
        } else if (e.target.id === 'trBudgetReviewForm') {
            e.preventDefault();
            const bdgId = document.getElementById('trReviewBudgetId').value;
            const res = await fetch(`/api/treasurer/budgets/${bdgId}/review`, {
                method: 'PUT', headers,
                body: JSON.stringify({
                    decision: document.getElementById('trReviewDecision').value,
                    treasurer_comments: document.getElementById('trReviewComments').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('trReviewMsg'); if (_el) _el.innerText = res.ok ? 'Review recorded and routed!' : data.error; }
            if (res.ok) {
                setTimeout(() => { { const _el = document.getElementById('trBudgetReviewModal'); if (_el) _el.style.display = 'none'; } loadTreasurerDashboard(); }, 400);
            }
        } else if (e.target.id === 'trDocArchiveForm') {
            e.preventDefault();
            const res = await fetch('/api/treasurer/documents', {
                method: 'POST', headers,
                body: JSON.stringify({
                    doc_type: document.getElementById('trDocType').value,
                    doc_date: document.getElementById('trDocDate').value,
                    title: document.getElementById('trDocTitle').value,
                    related_tx_ref: document.getElementById('trDocTxRef').value,
                    file_url: document.getElementById('trDocFileUrl').value,
                    notes: document.getElementById('trDocNotes').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('trDocFormMsg'); if (_el) _el.innerText = res.ok ? `Archived (${data.doc_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('trDocArchiveModal'); if (_el) _el.style.display = 'none'; } loadTreasurerDashboard(); }, 400);
            }
        }
    });

    setTimeout(loadTreasurerDashboard, 220);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadTreasurerDashboard, 550));
})();

// =========================================================================
// 6-STEP FINANCIAL WORKFLOW & TWO-LEVEL REPORTING CONTROLLER
// =========================================================================
(function initSixStepFinancialGovernance() {
    function formatTzs(v) {
        return 'TZS ' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    // Intercept Mark Paid button to capture Step 4 Payment Channel & Evidence
    document.addEventListener('click', async (e) => {
        const paidBtn = e.target.closest('.tr-mark-paid-btn');
        if (paidBtn) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const txId = paidBtn.getAttribute('data-tx-id');
            { const _el = document.getElementById('payTxId'); if (_el) _el.value = txId; }
            { const _el = document.getElementById('payFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('trPaymentModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        // Open Level B Member Financial Summary Modal
        if (e.target.closest('#btnOpenMemberFinanceSummary, [data-type="finance-public"]')) {
            const modal = document.getElementById('memberFinanceModal');
            const box = document.getElementById('memberFinanceContent');
            if (modal) modal.style.display = 'flex';
            if (box) {
                const res = await fetch('/api/member/financial-summary', {
                    headers: { 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') }
                });
                const data = await res.json();
                if (res.ok) {
                    box.innerHTML = `
                        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:10px; margin-bottom:16px;">
                            <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Total Income</small><div style="font-size:1.15rem; font-weight:800; color:#34d399; margin-top:4px;">${formatTzs(data.totalIncome)}</div></div>
                            <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Total Expenditure</small><div style="font-size:1.15rem; font-weight:800; color:#f87171; margin-top:4px;">${formatTzs(data.totalExpenditure)}</div></div>
                            <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Available Balance</small><div style="font-size:1.15rem; font-weight:800; color:#60a5fa; margin-top:4px;">${formatTzs(data.availableBalance)}</div></div>
                        </div>
                        <h4 style="font-size:0.95rem; color:var(--emerald); margin-bottom:8px;">Approved Departmental Allocations (${data.period})</h4>
                        ${data.approvedAllocations.length ? data.approvedAllocations.map(a => `
                            <div class="user-row" style="display:flex; justify-content:space-between; font-size:0.84rem;">
                                <div><strong>${a.department}</strong> — ${a.purpose}</div>
                                <strong style="color:var(--emerald-bright);">${formatTzs(a.approved_amount)}</strong>
                            </div>
                        `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No approved departmental budget allocations published yet.</p>'}
                    `;
                }
            }
        }
    }, true);

    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'trCompletePaymentForm') {
            e.preventDefault();
            const txId = document.getElementById('payTxId').value;
            const msg = document.getElementById('payFormMsg');
            const res = await fetch(`/api/treasurer/transactions/${txId}/status`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
                },
                body: JSON.stringify({
                    status: 'Paid',
                    payment_channel: document.getElementById('payChannel').value,
                    payment_evidence_url: document.getElementById('payEvidenceUrl').value
                })
            });
            const data = await res.json();
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Payment recorded with voucher evidence!' : (data.error || 'Failed to record payment.');
            }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => {
                    { const _el = document.getElementById('trPaymentModal'); if (_el) _el.style.display = 'none'; }
                    document.querySelector('[data-tr-view="overview"]')?.click();
                }, 400);
            }
        }
    });
})();



// =========================================================================
// MINISTER PANEL CONTROLLER (DEPARTMENT ISOLATION & ACTIVITY WORKFLOW)
// =========================================================================
(function initMinisterDepartmentPanel() {
    let minState = {
        department: 'Ministry of Academic Affairs',
        cards: {},
        progressStats: {},
        budgetOverview: {},
        activities: [],
        budgets: [],
        reports: [],
        activeView: 'overview'
    };

    function formatTzs(v) {
        return 'TZS ' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    function renderMinisterSidebar() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('dynamicSidebarNav');
        if (!token || role !== 'Minister' || !nav) return;

        const ico = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>';
        const dashIco = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';

        nav.innerHTML = `
            <div class="sidebar-group-label">DASHBOARD</div>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'overview' ? 'active' : ''}" data-min-view="overview"><span class="nav-ico">${dashIco}</span><span class="nav-label">Department Overview</span></button>

            <div class="sidebar-group-label">DEPARTMENT MANAGEMENT</div>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'my-dept' ? 'active' : ''}" data-min-view="my-dept"><span class="nav-ico">${ico}</span><span class="nav-label">My Department</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'activities' ? 'active' : ''}" data-min-view="activities"><span class="nav-ico">${ico}</span><span class="nav-label">Department Activities</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'planning' ? 'active' : ''}" data-min-view="planning"><span class="nav-ico">${ico}</span><span class="nav-label">Activity Planning</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'calendar' ? 'active' : ''}" data-min-view="calendar"><span class="nav-ico">${ico}</span><span class="nav-label">Activity Calendar</span></button>

            <div class="sidebar-group-label">BUDGET MANAGEMENT</div>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'submit-budget' ? 'active' : ''}" data-min-view="submit-budget"><span class="nav-ico">${ico}</span><span class="nav-label">Submit Budget Request</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'my-budgets' ? 'active' : ''}" data-min-view="my-budgets"><span class="nav-ico">${ico}</span><span class="nav-label">My Budget Requests</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'approved-budgets' ? 'active' : ''}" data-min-view="approved-budgets"><span class="nav-ico">${ico}</span><span class="nav-label">Approved Budgets</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'expenditure-view' ? 'active' : ''}" data-min-view="expenditure-view"><span class="nav-ico">${ico}</span><span class="nav-label">Expenditure Overview</span></button>

            <div class="sidebar-group-label">REPORTS</div>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'impl-reports' ? 'active' : ''}" data-min-view="impl-reports"><span class="nav-ico">${ico}</span><span class="nav-label">Implementation Reports</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'progress-reports' ? 'active' : ''}" data-min-view="progress-reports"><span class="nav-ico">${ico}</span><span class="nav-label">Department Progress</span></button>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'report-history' ? 'active' : ''}" data-min-view="report-history"><span class="nav-ico">${ico}</span><span class="nav-label">Report History</span></button>

            <div class="sidebar-group-label">ACCOUNT</div>
            <button type="button" class="sidebar-link min-side-nav ${minState.activeView === 'notifications' ? 'active' : ''}" data-min-view="notifications"><span class="nav-ico">${ico}</span><span class="nav-label">Notifications</span></button>
            <button type="button" class="sidebar-link" data-type="profile"><span class="nav-ico">${ico}</span><span class="nav-label">Account Settings</span></button>
            <button type="button" id="minSidebarLogoutBtn" class="sidebar-link"><span class="nav-ico">${ico}</span><span class="nav-label">Logout</span></button>
        `;
    }

    async function loadMinisterDashboard() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const minPanel = document.getElementById('ministerWorkspace');

        if (!minPanel) return;
        if (!token || role !== 'Minister') {
            minPanel.style.display = 'none';
            return;
        }

        minPanel.style.display = 'flex';
        const genericMatrix = document.getElementById('roleMatrixSection');
        const secPanel = document.getElementById('generalSecretaryWorkspace');
        const trPanel = document.getElementById('treasurerWorkspace');
        const wfPanel = document.getElementById('welfareWorkspaceSection');
        if (genericMatrix) genericMatrix.style.display = 'none';
        if (secPanel) secPanel.style.display = 'none';
        if (trPanel) trPanel.style.display = 'none';
        if (wfPanel) wfPanel.style.display = 'none';

        renderMinisterSidebar();

        try {
            const res = await fetch('/api/minister/dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            minState.department = data.department;
            minState.cards = data.cards || {};
            minState.progressStats = data.progressStats || {};
            minState.budgetOverview = data.budgetOverview || {};
            minState.activities = data.activities || [];
            minState.budgets = data.budgets || [];
            minState.reports = data.reports || [];

            { const _el = document.getElementById('minDeptBadge'); if (_el) _el.innerText = `DEPARTMENT: ${data.department.toUpperCase()}`; }
            { const _el = document.getElementById('minWelcomeTitle'); if (_el) _el.innerText = `Welcome, ${data.ministerName} (${data.department})`; }

            { const _el = document.getElementById('minCardPlanned'); if (_el) _el.innerText = minState.cards.plannedActivities || 0; }
            { const _el = document.getElementById('minCardOngoing'); if (_el) _el.innerText = minState.cards.ongoingActivities || 0; }
            { const _el = document.getElementById('minCardCompleted'); if (_el) _el.innerText = minState.cards.completedActivities || 0; }
            { const _el = document.getElementById('minCardPendingAct'); if (_el) _el.innerText = minState.cards.pendingActivities || 0; }
            { const _el = document.getElementById('minCardBudgets'); if (_el) _el.innerText = minState.cards.budgetRequests || 0; }
            { const _el = document.getElementById('minCardPendingRep'); if (_el) _el.innerText = minState.cards.pendingReports || 0; }

            renderOverviewChartsAndTable();
            if (minState.activeView !== 'overview') {
                switchMinisterView(minState.activeView, false);
            }
        } catch (e) {}
    }

    function renderOverviewChartsAndTable() {
        const p = minState.progressStats;
        const total = Math.max((p.planned || 0) + (p.ongoing || 0) + (p.completed || 0) + (p.delayed || 0), 1);
        const progEl = document.getElementById('minActivityProgressChart');
        if (progEl) {
            const rows = [
                { label: 'Planned Activities', val: p.planned || 0, color: '#3b82f6' },
                { label: 'Ongoing Implementation', val: p.ongoing || 0, color: '#a855f7' },
                { label: 'Completed Activities', val: p.completed || 0, color: '#10b981' },
                { label: 'Postponed / Delayed', val: p.delayed || 0, color: '#eab308' }
            ];
            progEl.innerHTML = rows.map(r => {
                const pct = Math.round((r.val / total) * 100);
                return `
                    <div class="bar-row">
                        <div class="bar-meta"><span>${r.label}</span><strong>${r.val} (${pct}%)</strong></div>
                        <div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${r.color};"></div></div>
                    </div>
                `;
            }).join('');
        }

        const b = minState.budgetOverview;
        const bdgEl = document.getElementById('minBudgetOverviewBox');
        if (bdgEl) {
            bdgEl.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:10px;">
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Requested Budget</small><strong style="color:#c084fc; font-size:0.9rem;">${formatTzs(b.requested)}</strong></div>
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Approved Budget</small><strong style="color:#34d399; font-size:0.9rem;">${formatTzs(b.approved)}</strong></div>
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Recorded Expenditure</small><strong style="color:#f87171; font-size:0.9rem;">${formatTzs(b.expenditure)}</strong></div>
                    <div style="background:var(--input-bg); padding:10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Remaining Budget</small><strong style="color:#60a5fa; font-size:0.9rem;">${formatTzs(b.remaining)}</strong></div>
                </div>
            `;
        }

        const recTable = document.getElementById('minRecentActivitiesTable');
        if (recTable) {
            recTable.innerHTML = minState.activities.length ? renderActivitiesTable(minState.activities.slice(0, 8)) : '<p style="color:var(--text-muted); padding:12px;">No departmental activities planned yet. Click <strong>+ Plan Activity</strong> above to create one.</p>';
        }
    }

    function renderActivitiesTable(list) {
        return `
            <table class="wf-mgmt-table">
                <thead><tr><th>Activity</th><th>Planned Date</th><th>Budget Status</th><th>Progress</th><th>Action</th></tr></thead>
                <tbody>
                    ${list.map(a => {
                        const linkedBdg = minState.budgets.find(b => b.activity_ref === a.activity_ref);
                        const bdgStatus = linkedBdg ? linkedBdg.status : (Number(a.estimated_budget) > 0 ? 'Pending Request' : 'No Funds Req.');
                        return `
                            <tr>
                                <td data-label="Activity"><strong style="color:var(--emerald-bright);">${a.activity_ref}</strong> — <strong>${a.title}</strong><br><small style="color:var(--text-muted);">Est. Budget: ${formatTzs(a.estimated_budget)}</small></td>
                                <td data-label="Planned Date">${a.planned_date}</td>
                                <td data-label="Budget Status"><span class="feat-cat-pill">${bdgStatus}</span></td>
                                <td data-label="Progress"><span class="wf-status-pill ${a.status === 'Completed' ? 'st-resolved' : (a.status === 'Ongoing' ? 'st-progress' : 'st-review')}"><i class="st-dot"></i> ${a.status}</span></td>
                                <td data-label="Action">
                                    <button type="button" class="btn-outline open-min-progress-btn" data-act-id="${a.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem; border-color:var(--emerald); color:var(--emerald);">View / Update</button>
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }

    function switchMinisterView(viewKey, shouldScroll = true) {
        minState.activeView = viewKey;
        const ovEl = document.getElementById('minOverviewSection');
        const subEl = document.getElementById('minSubmoduleCard');

        document.querySelectorAll('.min-side-nav').forEach(b => b.classList.toggle('active', b.getAttribute('data-min-view') === viewKey));

        if (viewKey === 'overview') {
            if (ovEl) ovEl.style.display = 'flex';
            if (subEl) subEl.style.display = 'none';
            if (shouldScroll) document.getElementById('ministerWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        if (viewKey === 'planning') {
            { const _el = document.getElementById('minActFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('minActDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
            { const _el = document.getElementById('minActivityPlanModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (viewKey === 'submit-budget') {
            { const _el = document.getElementById('minBdgFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('minBudgetRequestModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (ovEl) ovEl.style.display = 'none';
        if (subEl) subEl.style.display = 'block';

        const titles = {
            'my-dept': ['DEPARTMENT MANAGEMENT', `My Department — ${minState.department}`, 'Departmental mandate, leadership overview, and isolated operational records.', '+ Plan Activity'],
            activities: ['DEPARTMENT MANAGEMENT', 'Department Activities & Implementation', 'View planned, approved, ongoing, and completed activities.', '+ Plan Activity'],
            calendar: ['DEPARTMENT MANAGEMENT', 'Departmental Activity Calendar', 'Chronological schedule of upcoming departmental activities.', '+ Plan Activity'],
            'my-budgets': ['BUDGET MANAGEMENT', 'My Departmental Budget Requests', 'Track Draft, Pending Review, Returned, Approved, and Rejected requests.', '+ Submit Budget Request'],
            'approved-budgets': ['BUDGET MANAGEMENT', 'Approved Departmental Budgets', 'Authorized allocations approved by the President / Authorised Committee.', '+ Submit Budget Request'],
            'expenditure-view': ['BUDGET MANAGEMENT', 'Departmental Expenditure Overview (Read-Only)', 'Financial summary for your department (Treasurer-managed ledger).', '+ Submit Budget Request'],
            'impl-reports': ['REPORTS', 'Activity Implementation Reports', 'Submit and manage implementation reports with achievements, challenges, and evidence.', '+ New Implementation Report'],
            'progress-reports': ['REPORTS', 'Department Progress Summary', 'Overview of departmental implementation milestones and budget utilization.', '+ New Implementation Report'],
            'report-history': ['REPORTS', 'Submitted Report History', 'Archive of all draft and submitted departmental reports.', '+ New Implementation Report'],
            notifications: ['ACCOUNT', 'Departmental Notifications & Review Comments', 'Treasurer review comments, returned budget requests, and upcoming activities.', '+ Plan Activity']
        };

        const m = titles[viewKey] || titles.activities;
        { const _el = document.getElementById('minSubKicker'); if (_el) _el.innerText = m[0]; }
        { const _el = document.getElementById('minSubTitle'); if (_el) _el.innerText = m[1]; }
        { const _el = document.getElementById('minSubSubtitle'); if (_el) _el.innerText = m[2]; }
        const actBtn = document.getElementById('btnMinPrimaryAction');
        actBtn.innerText = m[3];
        actBtn.setAttribute('data-min-action', viewKey);

        renderMinisterSubmoduleContent(viewKey);
        if (shouldScroll) setTimeout(() => subEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    function renderMinisterSubmoduleContent(viewKey) {
        const box = document.getElementById('minSubmoduleContent');
        if (!box) return;
        const q = (document.getElementById('minSearchInput')?.value || '').toLowerCase().trim();

        if (viewKey === 'activities' || viewKey === 'calendar' || viewKey === 'my-dept') {
            const list = minState.activities.filter(a => !q || a.title.toLowerCase().includes(q) || a.activity_ref.toLowerCase().includes(q));
            box.innerHTML = list.length ? renderActivitiesTable(list) : '<p style="color:var(--text-muted); padding:14px;">No activities recorded for your department yet.</p>';
            return;
        }

        if (viewKey === 'my-budgets' || viewKey === 'approved-budgets') {
            let list = minState.budgets;
            if (viewKey === 'approved-budgets') list = list.filter(b => b.status === 'Approved');
            list = list.filter(b => !q || b.purpose.toLowerCase().includes(q) || b.budget_ref.toLowerCase().includes(q));

            box.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Budget ID</th><th>Activity</th><th>Purpose</th><th>Requested</th><th>Status</th><th>Treasurer Review Comments</th></tr></thead>
                    <tbody>
                        ${list.map(b => `
                            <tr>
                                <td data-label="Budget ID"><strong style="color:var(--emerald-bright);">${b.budget_ref}</strong></td>
                                <td data-label="Activity">${b.activity_ref || 'General'}</td>
                                <td data-label="Purpose"><strong>${b.purpose}</strong><br><small style="color:var(--text-muted);">${b.budget_breakdown || ''}</small></td>
                                <td data-label="Requested">${formatTzs(b.requested_amount)}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${b.status}</span></td>
                                <td data-label="Review Notes"><small style="color:var(--text-muted);">${b.treasurer_comments || 'Awaiting review'}</small></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No departmental budget requests found.</p>';
            return;
        }

        if (viewKey === 'expenditure-view' || viewKey === 'progress-reports') {
            const b = minState.budgetOverview;
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:12px;">
                    <div class="ng-panel"><h4>Requested Budget</h4><strong style="font-size:1.3rem; color:#c084fc;">${formatTzs(b.requested)}</strong></div>
                    <div class="ng-panel"><h4>Approved Budget</h4><strong style="font-size:1.3rem; color:#34d399;">${formatTzs(b.approved)}</strong></div>
                    <div class="ng-panel"><h4>Recorded Expenditure</h4><strong style="font-size:1.3rem; color:#f87171;">${formatTzs(b.expenditure)}</strong></div>
                    <div class="ng-panel"><h4>Remaining Budget</h4><strong style="font-size:1.3rem; color:#60a5fa;">${formatTzs(b.remaining)}</strong></div>
                </div>
            `;
            return;
        }

        if (viewKey === 'impl-reports' || viewKey === 'report-history') {
            const list = minState.reports.filter(r => !q || r.activity_title.toLowerCase().includes(q) || r.report_ref.toLowerCase().includes(q));
            box.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Report Ref</th><th>Activity</th><th>Date</th><th>Expenditure</th><th>Status</th><th>Summary</th></tr></thead>
                    <tbody>
                        ${list.map(r => `
                            <tr>
                                <td data-label="Report Ref"><strong style="color:var(--emerald-bright);">${r.report_ref}</strong></td>
                                <td data-label="Activity"><strong>${r.activity_title}</strong></td>
                                <td data-label="Date">${r.implementation_date}</td>
                                <td data-label="Expenditure">${formatTzs(r.actual_expenditure)}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${r.status}</span></td>
                                <td data-label="Summary"><small style="color:var(--text-muted);">${r.achievements || r.activities_conducted}</small></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No implementation reports recorded yet. Click <strong>+ New Implementation Report</strong> above.</p>';
            return;
        }

        if (viewKey === 'notifications') {
            const notes = minState.budgets.filter(b => b.treasurer_comments);
            box.innerHTML = notes.length ? notes.map(n => `
                <div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">${n.status}</span> <strong>${n.budget_ref}</strong>: ${n.treasurer_comments}</div>
            `).join('') : '<p style="color:var(--text-muted); padding:14px;">No new Treasurer review notifications for your department.</p>';
        }
    }

    document.addEventListener('click', (e) => {
        const navBtn = e.target.closest('.min-side-nav, .min-nav-jump');
        if (navBtn) {
            const view = navBtn.getAttribute('data-min-view');
            if (navBtn.closest('#mocusmaSidebar')) {
                document.body.classList.add('sidebar-hidden');
                document.getElementById('mocusmaSidebar')?.classList.remove('open');
                document.getElementById('sidebarBackdrop')?.classList.remove('show');
            }
            if (view) switchMinisterView(view, true);
            return;
        }

        if (e.target.id === 'btnMinBackOverview') {
            switchMinisterView('overview', true);
            return;
        }

        if (e.target.id === 'btnMinQuickPlanAct') {
            { const _el = document.getElementById('minActFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('minActDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
            { const _el = document.getElementById('minActivityPlanModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnMinQuickReqBudget') {
            { const _el = document.getElementById('minBdgFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('minBudgetRequestModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnMinQuickSubmitReport') {
            { const _el = document.getElementById('minRepFormMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('minRepDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
            { const _el = document.getElementById('minImplReportModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnMinPrimaryAction') {
            const act = e.target.getAttribute('data-min-action');
            if (act === 'my-budgets' || act === 'approved-budgets' || act === 'expenditure-view') {
                { const _el = document.getElementById('minBudgetRequestModal'); if (_el) _el.style.display = 'flex'; }
            } else if (act === 'impl-reports' || act === 'progress-reports' || act === 'report-history') {
                { const _el = document.getElementById('minRepDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
                { const _el = document.getElementById('minImplReportModal'); if (_el) _el.style.display = 'flex'; }
            } else {
                { const _el = document.getElementById('minActDate'); if (_el) _el.value = new Date().toISOString().slice(0, 10); }
                { const _el = document.getElementById('minActivityPlanModal'); if (_el) _el.style.display = 'flex'; }
            }
            return;
        }

        const progBtn = e.target.closest('.open-min-progress-btn');
        if (progBtn) {
            const act = minState.activities.find(a => String(a.id) === String(progBtn.getAttribute('data-act-id')));
            if (!act) return;
            { const _el = document.getElementById('minProgActId'); if (_el) _el.value = act.id; }
            { const _el = document.getElementById('minProgStatus'); if (_el) _el.value = act.status; }
            { const _el = document.getElementById('minProgNotes'); if (_el) _el.value = act.progress_notes || ''; }
            { const _el = document.getElementById('minProgEvidence'); if (_el) _el.value = act.evidence_url || ''; }
            { const _el = document.getElementById('minProgMsg'); if (_el) _el.innerText = ''; }
            document.getElementById('minProgressActSummary').innerHTML = `
                <div style="background:var(--input-bg); border:1px solid var(--border-color); border-radius:10px; padding:10px; font-size:0.84rem;">
                    <strong>${act.activity_ref}: ${act.title}</strong><br>
                    <small style="color:var(--text-muted);">Planned Date: ${act.planned_date} • Est. Budget: ${formatTzs(act.estimated_budget)}</small>
                </div>
            `;
            { const _el = document.getElementById('minActivityProgressModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnOpenMinDeptSwitch') {
            { const _el = document.getElementById('minDeptSelect'); if (_el) _el.value = minState.department; }
            { const _el = document.getElementById('minDeptMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('minDeptSwitchModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'minQuickProfileBtn') {
            document.getElementById('btnOpenProfile')?.click();
            return;
        }

        if (e.target.id === 'minSidebarLogoutBtn') {
            document.getElementById('btnLogout')?.click();
            return;
        }

        if (e.target.id === 'btnLogout') {
            const minPanel = document.getElementById('ministerWorkspace');
            if (minPanel) minPanel.style.display = 'none';
        }
    });

    document.addEventListener('submit', async (e) => {
        const headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token')
        };

        if (e.target.id === 'minActivityPlanForm') {
            e.preventDefault();
            const res = await fetch('/api/minister/activities', {
                method: 'POST', headers,
                body: JSON.stringify({
                    title: document.getElementById('minActTitle').value,
                    planned_date: document.getElementById('minActDate').value,
                    description: document.getElementById('minActDesc').value,
                    objectives: document.getElementById('minActObjectives').value,
                    expected_outcomes: document.getElementById('minActOutcomes').value,
                    required_resources: document.getElementById('minActResources').value,
                    estimated_budget: document.getElementById('minActEstBudget').value,
                    supporting_docs: document.getElementById('minActDocs').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('minActFormMsg'); if (_el) _el.innerText = res.ok ? `Activity planned (${data.activity_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('minActivityPlanModal'); if (_el) _el.style.display = 'none'; } loadMinisterDashboard(); }, 400);
            }
        } else if (e.target.id === 'minBudgetRequestForm') {
            e.preventDefault();
            const res = await fetch('/api/minister/budgets', {
                method: 'POST', headers,
                body: JSON.stringify({
                    activity_ref: document.getElementById('minBdgActRef').value,
                    requested_amount: document.getElementById('minBdgAmount').value,
                    purpose: document.getElementById('minBdgPurpose').value,
                    budget_breakdown: document.getElementById('minBdgBreakdown').value,
                    supporting_doc_url: document.getElementById('minBdgDocs').value,
                    submit_mode: document.getElementById('minBdgSubmitMode').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('minBdgFormMsg'); if (_el) _el.innerText = res.ok ? `Budget request saved (${data.budget_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('minBudgetRequestModal'); if (_el) _el.style.display = 'none'; } loadMinisterDashboard(); }, 400);
            }
        } else if (e.target.id === 'minActivityProgressForm') {
            e.preventDefault();
            const actId = document.getElementById('minProgActId').value;
            const res = await fetch(`/api/minister/activities/${actId}/progress`, {
                method: 'PUT', headers,
                body: JSON.stringify({
                    status: document.getElementById('minProgStatus').value,
                    progress_notes: document.getElementById('minProgNotes').value,
                    evidence_url: document.getElementById('minProgEvidence').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('minProgMsg'); if (_el) _el.innerText = res.ok ? 'Implementation status updated!' : data.error; }
            if (res.ok) {
                setTimeout(() => { { const _el = document.getElementById('minActivityProgressModal'); if (_el) _el.style.display = 'none'; } loadMinisterDashboard(); }, 400);
            }
        } else if (e.target.id === 'minImplReportForm') {
            e.preventDefault();
            const res = await fetch('/api/minister/reports', {
                method: 'POST', headers,
                body: JSON.stringify({
                    activity_title: document.getElementById('minRepActTitle').value,
                    implementation_date: document.getElementById('minRepDate').value,
                    activities_conducted: document.getElementById('minRepConducted').value,
                    achievements: document.getElementById('minRepAchievements').value,
                    challenges: document.getElementById('minRepChallenges').value,
                    actual_expenditure: document.getElementById('minRepExpense').value,
                    supporting_evidence: document.getElementById('minRepEvidence').value,
                    recommendations: document.getElementById('minRepRecs').value,
                    status: document.getElementById('minRepStatus').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('minRepMsg'); if (_el) _el.innerText = res.ok ? `Report saved (${data.report_ref})!` : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('minImplReportModal'); if (_el) _el.style.display = 'none'; } loadMinisterDashboard(); }, 400);
            }
        } else if (e.target.id === 'minSetDeptForm') {
            e.preventDefault();
            const res = await fetch('/api/minister/department', {
                method: 'PUT', headers,
                body: JSON.stringify({ department: document.getElementById('minDeptSelect').value })
            });
            const data = await res.json();
            { const _el = document.getElementById('minDeptMsg'); if (_el) _el.innerText = res.ok ? 'Department updated!' : data.error; }
            if (res.ok) {
                setTimeout(() => { { const _el = document.getElementById('minDeptSwitchModal'); if (_el) _el.style.display = 'none'; } loadMinisterDashboard(); }, 350);
            }
        }
    });

    setTimeout(loadMinisterDashboard, 220);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadMinisterDashboard, 550));
})();



// =========================================================================
// AUDIT & COMPLIANCE DESK CONTROLLER (SUPERVISORY / AUDIT COMMITTEE)
// =========================================================================
(function initAuditComplianceDesk() {
    let audState = {
        cards: {},
        financialOverview: {},
        findingsOverview: {},
        transactions: [],
        findings: [],
        recommendations: [],
        documents: [],
        complianceChecks: [],
        auditLogs: [],
        activeView: 'overview',
        selectedTxId: null
    };

    function formatTzs(v) {
        return 'TZS ' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    function renderAuditSidebar() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('dynamicSidebarNav');
        if (!token || role !== 'Audit Committee' || !nav) return;

        const ico = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>';
        const dashIco = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';

        nav.innerHTML = `
            <div class="sidebar-group-label">DASHBOARD</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'overview' ? 'active' : ''}" data-aud-view="overview"><span class="nav-ico">${dashIco}</span><span class="nav-label">Audit Overview</span></button>
            <div class="sidebar-group-label">FINANCIAL AUDIT</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'income' ? 'active' : ''}" data-aud-view="income"><span class="nav-ico">${ico}</span><span class="nav-label">Income Records</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'expenditure' ? 'active' : ''}" data-aud-view="expenditure"><span class="nav-ico">${ico}</span><span class="nav-label">Expenditure Records</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'transactions' ? 'active' : ''}" data-aud-view="transactions"><span class="nav-ico">${ico}</span><span class="nav-label">Financial Transactions</span></button>
            <div class="sidebar-group-label">DOCUMENT VERIFICATION</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'doc-verify' ? 'active' : ''}" data-aud-view="doc-verify"><span class="nav-ico">${ico}</span><span class="nav-label">Receipts & Invoices</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'missing-docs' ? 'active' : ''}" data-aud-view="missing-docs"><span class="nav-ico">${ico}</span><span class="nav-label">Missing Documents</span></button>
            <div class="sidebar-group-label">AUDIT MANAGEMENT</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'reviews' ? 'active' : ''}" data-aud-view="reviews"><span class="nav-ico">${ico}</span><span class="nav-label">Audit Reviews</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'findings' ? 'active' : ''}" data-aud-view="findings"><span class="nav-ico">${ico}</span><span class="nav-label">Audit Findings</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'recommendations' ? 'active' : ''}" data-aud-view="recommendations"><span class="nav-ico">${ico}</span><span class="nav-label">Recommendations</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'reports' ? 'active' : ''}" data-aud-view="reports"><span class="nav-ico">${ico}</span><span class="nav-label">Audit Reports (PDF)</span></button>
            <div class="sidebar-group-label">COMPLIANCE MONITORING</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'procedures' ? 'active' : ''}" data-aud-view="procedures"><span class="nav-ico">${ico}</span><span class="nav-label">Financial Procedures</span></button>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'sod' ? 'active' : ''}" data-aud-view="sod"><span class="nav-ico">${ico}</span><span class="nav-label">Separation of Duties</span></button>
            <div class="sidebar-group-label">AUDIT TRAIL</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'trail' ? 'active' : ''}" data-aud-view="trail"><span class="nav-ico">${ico}</span><span class="nav-label">Protected Audit Trail</span></button>
            <div class="sidebar-group-label">ACCOUNT</div>
            <button type="button" class="sidebar-link aud-side-nav ${audState.activeView === 'notifications' ? 'active' : ''}" data-aud-view="notifications"><span class="nav-ico">${ico}</span><span class="nav-label">Notifications</span></button>
            <button type="button" class="sidebar-link" data-type="profile"><span class="nav-ico">${ico}</span><span class="nav-label">Account Settings</span></button>
            <button type="button" id="audSidebarLogoutBtn" class="sidebar-link"><span class="nav-ico">${ico}</span><span class="nav-label">Logout</span></button>
        `;
    }

    async function loadAuditDesk() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const name = localStorage.getItem('mocusma_name') || 'Audit Committee Member';
        const audPanel = document.getElementById('auditDeskWorkspace');

        if (!audPanel) return;
        if (!token || role !== 'Audit Committee') {
            audPanel.style.display = 'none';
            return;
        }

        audPanel.style.display = 'flex';
        ['roleMatrixSection', 'generalSecretaryWorkspace', 'treasurerWorkspace', 'ministerWorkspace', 'welfareWorkspaceSection'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });

        { const _el = document.getElementById('audWelcomeTitle'); if (_el) _el.innerText = 'Welcome, ' + name; }
        renderAuditSidebar();

        try {
            const res = await fetch('/api/audit/desk-dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            audState.cards = data.cards || {};
            audState.financialOverview = data.financialOverview || {};
            audState.findingsOverview = data.findingsOverview || {};
            audState.transactions = data.transactions || [];
            audState.findings = data.findings || [];
            audState.recommendations = data.recommendations || [];
            audState.documents = data.documents || [];
            audState.complianceChecks = data.complianceChecks || [];
            audState.auditLogs = data.auditLogs || [];

            { const _el = document.getElementById('audCardTotalTx'); if (_el) _el.innerText = audState.cards.totalTransactions || 0; }
            { const _el = document.getElementById('audCardReviewed'); if (_el) _el.innerText = audState.cards.transactionsReviewed || 0; }
            { const _el = document.getElementById('audCardPending'); if (_el) _el.innerText = audState.cards.pendingReviews || 0; }
            { const _el = document.getElementById('audCardFlagged'); if (_el) _el.innerText = audState.cards.flaggedTransactions || 0; }
            { const _el = document.getElementById('audCardMissingDocs'); if (_el) _el.innerText = audState.cards.missingDocuments || 0; }
            { const _el = document.getElementById('audCardFindings'); if (_el) _el.innerText = audState.cards.auditFindings || 0; }
            { const _el = document.getElementById('audCardPendingRecs'); if (_el) _el.innerText = audState.cards.pendingRecommendations || 0; }
            { const _el = document.getElementById('audCardCompleted'); if (_el) _el.innerText = audState.cards.completedReviews || 0; }
            { const _el = document.getElementById('audNotifCount'); if (_el) _el.innerText = (audState.cards.pendingReviews || 0) + (audState.cards.missingDocuments || 0); }

            renderAuditChartsAndQueue();
            if (audState.selectedTxId) {
                openTransactionAuditDetail(audState.selectedTxId);
            } else if (audState.activeView !== 'overview') {
                switchAuditView(audState.activeView, false);
            }
        } catch (e) {}
    }

    function renderAuditChartsAndQueue() {
        const c = audState.cards;
        const totTx = Math.max(c.totalTransactions || 0, 1);

        document.getElementById('audChartTxReview').innerHTML = [
            { label: 'Reviewed Transactions', val: c.transactionsReviewed || 0, color: '#10b981' },
            { label: 'Pending Reviews', val: c.pendingReviews || 0, color: '#eab308' },
            { label: 'Flagged Exceptions', val: c.flaggedTransactions || 0, color: '#ef4444' }
        ].map(r => {
            const pct = Math.round((r.val / totTx) * 100);
            return `<div class="bar-row"><div class="bar-meta"><span>${r.label}</span><strong>${r.val} (${pct}%)</strong></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${r.color};"></div></div></div>`;
        }).join('');

        const fin = audState.financialOverview;
        const maxFin = Math.max(fin.totalIncome || 0, fin.totalExpenditure || 0, 1);
        document.getElementById('audChartFinActivity').innerHTML = [
            { label: 'Recorded Income', val: fin.totalIncome || 0, color: '#10b981' },
            { label: 'Approved/Paid Expenditure', val: fin.totalExpenditure || 0, color: '#3b82f6' }
        ].map(r => {
            const pct = Math.round((r.val / maxFin) * 100);
            return `<div class="bar-row"><div class="bar-meta"><span>${r.label}</span><strong>${formatTzs(r.val)}</strong></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${r.color};"></div></div></div>`;
        }).join('');

        const fo = audState.findingsOverview;
        const maxFnd = Math.max((fo.open || 0) + (fo.underReview || 0) + (fo.resolved || 0), 1);
        document.getElementById('audChartFindings').innerHTML = [
            { label: 'Open Findings', val: fo.open || 0, color: '#ef4444' },
            { label: 'Under Review', val: fo.underReview || 0, color: '#eab308' },
            { label: 'Resolved Findings', val: fo.resolved || 0, color: '#10b981' },
            { label: 'Outstanding Recommendations', val: fo.outstandingRecs || 0, color: '#a855f7' }
        ].map(r => {
            const pct = Math.min(100, Math.round((r.val / maxFnd) * 100));
            return `<div class="bar-row"><div class="bar-meta"><span>${r.label}</span><strong>${r.val}</strong></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${r.color};"></div></div></div>`;
        }).join('');

        { const _el = document.getElementById('audOverviewTxTable'); if (_el) _el.innerHTML = renderAuditTxTable(audState.transactions.slice(0, 10)); }
    }

    function renderAuditTxTable(rows) {
        if (!rows.length) return '<p style="color:var(--text-muted); padding:12px;">No financial transactions recorded in the system yet.</p>';
        return `
            <table class="wf-mgmt-table">
                <thead><tr><th>Transaction ID</th><th>Date</th><th>Description</th><th>Amount</th><th>TX Status</th><th>Audit Status</th><th>Action</th></tr></thead>
                <tbody>
                    ${rows.map(t => {
                        const audSt = t.audit_status || 'Unreviewed';
                        const badgeStyle = audSt === 'Verified'
                            ? 'background:rgba(16,185,129,0.16); border-color:#10b981; color:#34d399;'
                            : (audSt === 'Flagged for Query'
                                ? 'background:rgba(239,68,68,0.16); border-color:#ef4444; color:#f87171;'
                                : 'background:rgba(234,179,8,0.16); border-color:#eab308; color:#facc15;');
                        return `
                            <tr>
                                <td data-label="Transaction ID"><strong style="color:var(--emerald-bright);">${t.tx_ref || ('TX-' + t.id)}</strong><br><small style="color:var(--text-muted);">${t.type}</small></td>
                                <td data-label="Date">${t.tx_date || ''}</td>
                                <td data-label="Description"><strong>${t.description}</strong><br><small style="color:var(--text-muted);">${t.department_activity || 'General'}</small></td>
                                <td data-label="Amount"><strong>${formatTzs(t.amount)}</strong></td>
                                <td data-label="TX Status"><span class="feat-cat-pill">${t.status || 'Pending'}</span></td>
                                <td data-label="Audit Status"><span class="feat-cat-pill" style="${badgeStyle}">${audSt}</span></td>
                                <td data-label="Action">
                                    <button type="button" class="btn-outline open-tx-audit-detail-btn" data-tx-id="${t.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem; border-color:#3b82f6; color:#60a5fa;">Audit Details</button>
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }

    function openTransactionAuditDetail(txId) {
        const tx = audState.transactions.find(t => String(t.id) === String(txId));
        if (!tx) return;
        audState.selectedTxId = tx.id;

        { const _el = document.getElementById('audOverviewSection'); if (_el) _el.style.display = 'none'; }
        { const _el = document.getElementById('audSubmoduleCard'); if (_el) _el.style.display = 'none'; }
        const detSec = document.getElementById('audTxDetailWorkspace');
        detSec.style.display = 'block';

        const txRef = tx.tx_ref || ('TX-' + tx.id);
        { const _el = document.getElementById('audDetHeaderTitle'); if (_el) _el.innerText = txRef + ' ? ' + tx.description; }
        { const _el = document.getElementById('audDetHeaderSub'); if (_el) _el.innerText = 'Amount: ' + formatTzs(tx.amount) + ' ? Date: ' + (tx.tx_date || 'N/A') + ' ? TX Status: ' + tx.status + ' ? Audit Status: ' + (tx.audit_status || 'Unreviewed'); }

        const relatedFindings = audState.findings.filter(f => (f.related_tx_ref || '').toLowerCase() === txRef.toLowerCase());
        const docUrl = tx.payment_evidence_url || tx.supporting_doc_url;

        document.getElementById('audDetBodyContainer').innerHTML = `
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:14px; margin-bottom:18px;">
                <div class="ng-panel">
                    <h4 style="color:var(--emerald-bright); margin-bottom:8px;">1. Transaction Information</h4>
                    <div style="font-size:0.85rem; line-height:1.6;">
                        <strong>Type:</strong> ${tx.type}<br>
                        <strong>Amount:</strong> ${formatTzs(tx.amount)}<br>
                        <strong>Category:</strong> ${tx.category || 'General'}<br>
                        <strong>Department:</strong> ${tx.department_activity || 'General Operations'}<br>
                        <strong>Source / Payee:</strong> ${tx.source_or_payee || '?'}
                    </div>
                </div>
                <div class="ng-panel">
                    <h4 style="color:#60a5fa; margin-bottom:8px;">2. Approval Chain & Separation</h4>
                    <div style="font-size:0.85rem; line-height:1.6;">
                        <strong>Initiated By:</strong> ${tx.initiated_by || '?'}<br>
                        <strong>Recorded By:</strong> ${tx.recorded_by_name || '?'}<br>
                        <strong>Approved By:</strong> ${tx.approved_by || '<span style="color:#facc15;">Not Yet Approved</span>'}<br>
                        <strong>Payment Channel:</strong> ${tx.payment_channel || '?'}<br>
                        <strong>Audited By:</strong> ${tx.audited_by || 'Pending Review'}
                    </div>
                </div>
                <div class="ng-panel">
                    <h4 style="color:#facc15; margin-bottom:8px;">3. Supporting Documents</h4>
                    <div style="font-size:0.85rem; line-height:1.6;">
                        <strong>Verification Status:</strong> <span class="feat-cat-pill">${tx.doc_verify_status || 'Pending Verification'}</span><br>
                        <strong>Attached Evidence:</strong> ${docUrl ? `<a href="${docUrl}" target="_blank" style="color:var(--emerald); text-decoration:underline;">Open Receipt / Voucher ?</a>` : '<span style="color:#f87171;">No Document Attached</span>'}<br>
                        <div style="margin-top:8px; display:flex; gap:6px; flex-wrap:wrap;">
                            <button type="button" class="btn-outline aud-doc-status-btn" data-tx-id="${tx.id}" data-doc-st="Verified" style="min-height:30px; padding:2px 8px; font-size:0.75rem; border-color:#10b981; color:#34d399;">Verify Doc</button>
                            <button type="button" class="btn-outline aud-doc-status-btn" data-tx-id="${tx.id}" data-doc-st="Missing" style="min-height:30px; padding:2px 8px; font-size:0.75rem; border-color:#ef4444; color:#f87171;">Mark Missing</button>
                        </div>
                    </div>
                </div>
            </div>
            <div style="background:rgba(15,61,46,0.28); border:1px solid rgba(16,185,129,0.35); border-radius:14px; padding:14px; margin-bottom:18px;">
                <strong style="display:block; font-size:0.86rem; color:var(--emerald-bright); margin-bottom:10px;">Supervisory Committee Audit Actions</strong>
                <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
                    <input type="text" id="audTxObsInput" placeholder="Enter audit observation or verification note..." value="${tx.audit_notes || ''}" style="flex:1; min-width:220px; min-height:38px; padding:6px 12px; border-radius:10px; border:1px solid var(--border-color); background:var(--input-bg); color:var(--text-main);">
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="btn aud-mark-tx-btn" data-tx-id="${tx.id}" data-aud-st="Verified">? Mark as Reviewed & Verified</button>
                    <button type="button" class="btn-outline aud-mark-tx-btn" data-tx-id="${tx.id}" data-aud-st="Flagged for Query" style="border-color:#ef4444; color:#f87171;">? Flag for Further Review</button>
                    <button type="button" class="btn-outline aud-create-fnd-for-tx" data-tx-ref="${txRef}" style="border-color:#a855f7; color:#c084fc;">+ Create Audit Finding</button>
                </div>
                <div id="audDetActionMsg" class="alert-msg"></div>
            </div>
            <div class="ng-panel">
                <h4 style="margin-bottom:8px;">Audit Findings & Observations on ${txRef}</h4>
                ${tx.audit_notes ? `<p style="font-size:0.85rem; margin-bottom:8px;"><strong>Latest Observation:</strong> ${tx.audit_notes}</p>` : ''}
                ${relatedFindings.length ? relatedFindings.map(f => `
                    <div class="user-row" style="font-size:0.84rem;">
                        <strong style="color:#f87171;">${f.finding_ref} [${f.risk_level} Risk]</strong> ? ${f.title}<br>
                        <small style="color:var(--text-muted);">${f.description} ? Recommendation: ${f.recommendation_text}</small>
                    </div>
                `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No formal audit findings logged against this transaction.</p>'}
            </div>
        `;

        setTimeout(() => detSec.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    function switchAuditView(viewKey, shouldScroll = true) {
        audState.activeView = viewKey;
        audState.selectedTxId = null;
        { const _el = document.getElementById('audTxDetailWorkspace'); if (_el) _el.style.display = 'none'; }

        document.querySelectorAll('.aud-side-nav').forEach(b => b.classList.toggle('active', b.getAttribute('data-aud-view') === viewKey));

        const ovEl = document.getElementById('audOverviewSection');
        const subEl = document.getElementById('audSubmoduleCard');

        if (viewKey === 'overview') {
            ovEl.style.display = 'flex';
            subEl.style.display = 'none';
            if (shouldScroll) document.getElementById('auditDeskWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        ovEl.style.display = 'none';
        subEl.style.display = 'block';

        const meta = {
            income: ['FINANCIAL AUDIT', 'Income Records Review', 'Examine all recorded club income transactions and receipts.', '+ Record Audit Finding'],
            expenditure: ['FINANCIAL AUDIT', 'Expenditure Records Review', 'Verify expenditure approvals, payees, and payment vouchers.', '+ Record Audit Finding'],
            transactions: ['FINANCIAL AUDIT', 'All Financial Transactions', 'Select any transaction to open full Audit Details.', '+ Record Audit Finding'],
            'doc-verify': ['DOCUMENT VERIFICATION', 'Receipts, Invoices & Supporting Documents', 'Verify supporting evidence attached to financial records.', '+ Record Audit Finding'],
            'missing-docs': ['DOCUMENT VERIFICATION', 'Transactions Missing Supporting Documents', 'Transactions lacking receipts, invoices, or payment evidence.', '+ Record Audit Finding'],
            reviews: ['AUDIT MANAGEMENT', 'Audit Reviews Queue', 'Monitor Verified, Pending, and Flagged transactions.', '+ Record Audit Finding'],
            findings: ['AUDIT MANAGEMENT', 'Formal Audit Findings Register', 'Recorded financial, documentation, approval, and procedural findings.', '+ Record Audit Finding'],
            recommendations: ['AUDIT MANAGEMENT', 'Audit Recommendations & Follow-Up', 'Monitor corrective actions assigned to responsible MoCUSMA offices.', '+ Issue Recommendation'],
            reports: ['AUDIT MANAGEMENT', 'Prepare Audit Reports (PDF Export)', 'Generate formal Supervisory & Audit Committee reports.', 'Export Full Audit PDF'],
            procedures: ['COMPLIANCE MONITORING', 'Financial Procedures Compliance', 'Automated checks against MoCUSMA 6-step financial rules.', '+ Record Audit Finding'],
            sod: ['COMPLIANCE MONITORING', 'Separation of Duties Verification', 'Verify that initiator, reviewer, approver, and auditor roles are strictly separated.', '+ Record Audit Finding'],
            trail: ['AUDIT TRAIL', 'Protected Immutable System Audit Trail', 'Tamper-protected log of system activities, approvals, and changes.', '+ Record Audit Finding'],
            notifications: ['ACCOUNT', 'Audit & Compliance Notifications', 'Pending reviews, missing evidence alerts, and open recommendations.', '+ Record Audit Finding']
        };

        const m = meta[viewKey] || meta.transactions;
        { const _el = document.getElementById('audSubKicker'); if (_el) _el.innerText = m[0]; }
        { const _el = document.getElementById('audSubTitle'); if (_el) _el.innerText = m[1]; }
        { const _el = document.getElementById('audSubSubtitle'); if (_el) _el.innerText = m[2]; }
        const actBtn = document.getElementById('btnAudPrimaryAction');
        actBtn.innerText = m[3];
        actBtn.setAttribute('data-aud-act', viewKey);

        renderAuditSubmoduleContent(viewKey);
        if (shouldScroll) setTimeout(() => subEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    function renderAuditSubmoduleContent(viewKey) {
        const box = document.getElementById('audSubmoduleContent');
        if (!box) return;
        const q = (document.getElementById('audSearchInput')?.value || '').toLowerCase().trim();

        if (viewKey === 'income') {
            box.innerHTML = renderAuditTxTable(audState.transactions.filter(t => t.type === 'Income' && (!q || t.description.toLowerCase().includes(q) || (t.tx_ref || '').toLowerCase().includes(q))));
            return;
        }
        if (viewKey === 'expenditure') {
            box.innerHTML = renderAuditTxTable(audState.transactions.filter(t => t.type === 'Expense' && (!q || t.description.toLowerCase().includes(q) || (t.tx_ref || '').toLowerCase().includes(q))));
            return;
        }
        if (viewKey === 'transactions' || viewKey === 'reviews' || viewKey === 'doc-verify') {
            box.innerHTML = renderAuditTxTable(audState.transactions.filter(t => !q || t.description.toLowerCase().includes(q) || (t.tx_ref || '').toLowerCase().includes(q)));
            return;
        }
        if (viewKey === 'missing-docs') {
            const missing = audState.transactions.filter(t => !t.supporting_doc_url && !t.payment_evidence_url);
            box.innerHTML = renderAuditTxTable(missing);
            return;
        }
        if (viewKey === 'findings') {
            box.innerHTML = audState.findings.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Finding ID</th><th>Title</th><th>Related TX</th><th>Category</th><th>Risk</th><th>Status</th><th>Update</th></tr></thead>
                    <tbody>
                        ${audState.findings.map(f => `
                            <tr>
                                <td data-label="Finding ID"><strong style="color:#c084fc;">${f.finding_ref}</strong></td>
                                <td data-label="Title"><strong>${f.title}</strong><br><small style="color:var(--text-muted);">${f.description}</small></td>
                                <td data-label="Related TX">${f.related_tx_ref || '?'}</td>
                                <td data-label="Category">${f.category}</td>
                                <td data-label="Risk"><span class="feat-cat-pill" style="${f.risk_level === 'Critical' || f.risk_level === 'High' ? 'color:#f87171; border-color:#ef4444;' : ''}">${f.risk_level}</span></td>
                                <td data-label="Status"><span class="feat-cat-pill">${f.status}</span></td>
                                <td data-label="Update">
                                    <select class="aud-fnd-status-sel" data-fnd-id="${f.id}" style="min-height:32px; padding:3px 8px; border-radius:8px; background:var(--input-bg); color:var(--text-main); border:1px solid var(--border-color); font-size:0.78rem;">
                                        <option value="Open" ${f.status === 'Open' ? 'selected' : ''}>Open</option>
                                        <option value="Under Review" ${f.status === 'Under Review' ? 'selected' : ''}>Under Review</option>
                                        <option value="Resolved" ${f.status === 'Resolved' ? 'selected' : ''}>Resolved</option>
                                    </select>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No audit findings recorded yet.</p>';
            return;
        }
        if (viewKey === 'recommendations') {
            box.innerHTML = audState.recommendations.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Rec ID</th><th>Finding</th><th>Recommendation</th><th>Responsible Office</th><th>Status</th><th>Monitor</th></tr></thead>
                    <tbody>
                        ${audState.recommendations.map(r => `
                            <tr>
                                <td data-label="Rec ID"><strong style="color:var(--emerald-bright);">${r.rec_ref}</strong></td>
                                <td data-label="Finding">${r.related_finding_ref || 'General'}</td>
                                <td data-label="Recommendation"><strong>${r.recommendation}</strong></td>
                                <td data-label="Office">${r.responsible_office}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${r.status}</span></td>
                                <td data-label="Monitor">
                                    <select class="aud-rec-status-sel" data-rec-id="${r.id}" style="min-height:32px; padding:3px 8px; border-radius:8px; background:var(--input-bg); color:var(--text-main); border:1px solid var(--border-color); font-size:0.78rem;">
                                        <option value="Pending" ${r.status === 'Pending' ? 'selected' : ''}>Pending</option>
                                        <option value="Under Review" ${r.status === 'Under Review' ? 'selected' : ''}>Under Review</option>
                                        <option value="Completed" ${r.status === 'Completed' ? 'selected' : ''}>Completed</option>
                                    </select>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No audit recommendations issued yet.</p>';
            return;
        }
        if (viewKey === 'procedures' || viewKey === 'sod') {
            box.innerHTML = audState.complianceChecks.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>TX Ref</th><th>Initiated By</th><th>Approved By</th><th>Recorded By</th><th>Audited By</th><th>Compliance Result</th></tr></thead>
                    <tbody>
                        ${audState.complianceChecks.map(c => `
                            <tr>
                                <td data-label="TX Ref"><strong>${c.tx_ref}</strong></td>
                                <td data-label="Initiator">${c.initiated_by}</td>
                                <td data-label="Approver">${c.approved_by}</td>
                                <td data-label="Recorder">${c.recorded_by}</td>
                                <td data-label="Auditor">${c.audited_by}</td>
                                <td data-label="Compliance">${c.compliant ? '<span style="color:#34d399; font-weight:700;">? Compliant</span>' : `<span style="color:#f87171; font-weight:700;">? ${c.issues.join('; ')}</span>`}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No transactions available for compliance inspection.</p>';
            return;
        }
        if (viewKey === 'trail') {
            box.innerHTML = audState.auditLogs.length ? audState.auditLogs.map(l => `
                <div class="user-row" style="font-size:0.83rem;">
                    <strong style="color:var(--emerald-bright);">${l.actor_name}</strong>: ${l.action}
                    <small style="color:var(--text-muted); float:right;">${new Date(l.created_at).toLocaleString()}</small>
                </div>
            `).join('') : '<p style="color:var(--text-muted); padding:14px;">No audit logs available.</p>';
            return;
        }
        if (viewKey === 'reports') {
            const reportList = [
                '1. Financial Transaction Audit Report',
                '2. Income Records Review Report',
                '3. Expenditure Records Review Report',
                '4. Supporting Documents Verification Report',
                '5. Financial Approval Compliance Report',
                '6. Audit Findings Report',
                '7. Outstanding Recommendations Report',
                '8. Periodic Audit Summary Report'
            ];
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px;">
                    ${reportList.map(rTitle => `
                        <div class="ng-panel" style="display:flex; flex-direction:column; justify-content:space-between; gap:10px;">
                            <strong style="font-size:0.9rem;">${rTitle}</strong>
                            <button type="button" class="btn aud-print-report-btn" data-rtitle="${rTitle}" style="min-height:34px; font-size:0.78rem;">Export PDF / Print</button>
                        </div>
                    `).join('')}
                </div>
            `;
            return;
        }
        if (viewKey === 'notifications') {
            const unrev = audState.transactions.filter(t => !t.audit_status || t.audit_status === 'Unreviewed');
            box.innerHTML = unrev.length ? unrev.map(t => `
                <div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">Pending Audit</span> <strong>${t.tx_ref || 'TX-' + t.id}</strong> (${t.description} ? ${formatTzs(t.amount)}) awaits Audit Committee verification.</div>
            `).join('') : '<p style="color:var(--text-muted); padding:14px;">All recorded transactions have been audited.</p>';
        }
    }

    function printAuditPdfReport(reportTitle) {
        const htmlMarkup = `
            <div style="font-family:Arial,sans-serif; color:#0f172a; padding:20px; background:#fff;">
                <h2 style="color:#0f3d2e; border-bottom:2px solid #10b981; padding-bottom:6px;">MoCUSMA SUPERVISORY & AUDIT COMMITTEE ? ${reportTitle.toUpperCase()}</h2>
                <p style="font-size:12px;">Prepared on: ${new Date().toLocaleDateString('en-GB')} | Prepared By: ${localStorage.getItem('mocusma_name') || 'Audit Committee'} | Total Transactions Examined: ${audState.cards.totalTransactions || 0} | Flagged: ${audState.cards.flaggedTransactions || 0}</p>
                <h3 style="color:#0f3d2e; font-size:14px;">Audit Findings Summary</h3>
                <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:16px;">
                    <thead><tr style="background:#0f3d2e; color:#fff;"><th style="padding:6px; border:1px solid #cbd5e1;">Finding ID</th><th style="padding:6px; border:1px solid #cbd5e1;">Title</th><th style="padding:6px; border:1px solid #cbd5e1;">TX Ref</th><th style="padding:6px; border:1px solid #cbd5e1;">Risk</th><th style="padding:6px; border:1px solid #cbd5e1;">Recommendation</th><th style="padding:6px; border:1px solid #cbd5e1;">Status</th></tr></thead>
                    <tbody>
                        ${audState.findings.length ? audState.findings.map(f => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${f.finding_ref}</td><td style="padding:6px; border:1px solid #cbd5e1;">${f.title}</td><td style="padding:6px; border:1px solid #cbd5e1;">${f.related_tx_ref || '?'}</td><td style="padding:6px; border:1px solid #cbd5e1;">${f.risk_level}</td><td style="padding:6px; border:1px solid #cbd5e1;">${f.recommendation_text}</td><td style="padding:6px; border:1px solid #cbd5e1;">${f.status}</td></tr>`).join('') : '<tr><td colspan="6" style="padding:6px; border:1px solid #cbd5e1;">No formal findings recorded.</td></tr>'}
                    </tbody>
                </table>
                <h3 style="color:#0f3d2e; font-size:14px;">Transactions Verification Ledger</h3>
                <table style="width:100%; border-collapse:collapse; font-size:11px;">
                    <thead><tr style="background:#f1f5f9;"><th style="padding:6px; border:1px solid #cbd5e1;">TX ID</th><th style="padding:6px; border:1px solid #cbd5e1;">Type</th><th style="padding:6px; border:1px solid #cbd5e1;">Description</th><th style="padding:6px; border:1px solid #cbd5e1;">Amount</th><th style="padding:6px; border:1px solid #cbd5e1;">Approved By</th><th style="padding:6px; border:1px solid #cbd5e1;">Audit Status</th></tr></thead>
                    <tbody>
                        ${audState.transactions.map(t => `<tr><td style="padding:6px; border:1px solid #cbd5e1;">${t.tx_ref || t.id}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.type}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.description}</td><td style="padding:6px; border:1px solid #cbd5e1;">${formatTzs(t.amount)}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.approved_by || 'Pending'}</td><td style="padding:6px; border:1px solid #cbd5e1;">${t.audit_status || 'Unreviewed'}</td></tr>`).join('')}
                    </tbody>
                </table>
            </div>
        `;
        let frame = document.getElementById('mocusmaHiddenPrintFrame');
        if (!frame) {
            frame = document.createElement('iframe');
            frame.id = 'mocusmaHiddenPrintFrame';
            frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
            document.body.appendChild(frame);
        }
        const doc = frame.contentWindow.document;
        doc.open();
        doc.write(`<!DOCTYPE html><html><head><title>${reportTitle}</title></head><body>${htmlMarkup}</body></html>`);
        doc.close();
        setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); }, 200);
    }

    document.addEventListener('click', async (e) => {
        const navBtn = e.target.closest('.aud-side-nav, .aud-nav-jump');
        if (navBtn) {
            const view = navBtn.getAttribute('data-aud-view');
            if (navBtn.closest('#mocusmaSidebar')) {
                document.body.classList.add('sidebar-hidden');
                document.getElementById('mocusmaSidebar')?.classList.remove('open');
                document.getElementById('sidebarBackdrop')?.classList.remove('show');
            }
            if (view) switchAuditView(view, true);
            return;
        }

        const detBtn = e.target.closest('.open-tx-audit-detail-btn');
        if (detBtn) {
            openTransactionAuditDetail(detBtn.getAttribute('data-tx-id'));
            return;
        }

        if (e.target.id === 'btnAudCloseDetail' || e.target.id === 'btnAudBackOverview') {
            switchAuditView('overview', true);
            return;
        }

        if (e.target.id === 'btnAudQuickNewFinding' || (e.target.id === 'btnAudPrimaryAction' && e.target.getAttribute('data-aud-act') !== 'recommendations' && e.target.getAttribute('data-aud-act') !== 'reports')) {
            { const _el = document.getElementById('audFndMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('audFndTxRef'); if (_el) _el.value = ''; }
            { const _el = document.getElementById('audFindingModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnAudQuickNewRec' || (e.target.id === 'btnAudPrimaryAction' && e.target.getAttribute('data-aud-act') === 'recommendations')) {
            { const _el = document.getElementById('audRecMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('audRecommendationModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnAudPrimaryAction' && e.target.getAttribute('data-aud-act') === 'reports') {
            printAuditPdfReport('Periodic Audit Summary Report');
            return;
        }

        const fndForTx = e.target.closest('.aud-create-fnd-for-tx');
        if (fndForTx) {
            { const _el = document.getElementById('audFndMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('audFndTxRef'); if (_el) _el.value = fndForTx.getAttribute('data-tx-ref') || ''; }
            { const _el = document.getElementById('audFindingModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        const markBtn = e.target.closest('.aud-mark-tx-btn');
        if (markBtn) {
            const txId = markBtn.getAttribute('data-tx-id');
            const st = markBtn.getAttribute('data-aud-st');
            const obs = document.getElementById('audTxObsInput')?.value || '';
            const res = await fetch('/api/audit/verify-transaction/' + txId, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
                body: JSON.stringify({ audit_status: st, audit_notes: obs })
            });
            const data = await res.json();
            const msg = document.getElementById('audDetActionMsg');
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Transaction audit status recorded as "' + st + '"!' : (data.error || 'Action blocked.');
            }
            if (res.ok) setTimeout(loadAuditDesk, 350);
            return;
        }

        const docVerBtn = e.target.closest('.aud-doc-status-btn');
        if (docVerBtn) {
            const txId = docVerBtn.getAttribute('data-tx-id');
            const docSt = docVerBtn.getAttribute('data-doc-st');
            await fetch('/api/audit/verify-document/' + txId, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
                body: JSON.stringify({ doc_verify_status: docSt })
            });
            loadAuditDesk();
            return;
        }

        const pdfBtn = e.target.closest('.aud-print-report-btn');
        if (pdfBtn) {
            printAuditPdfReport(pdfBtn.getAttribute('data-rtitle'));
            return;
        }

        if (e.target.id === 'audQuickProfileBtn') {
            document.getElementById('btnOpenProfile')?.click();
            return;
        }

        if (e.target.id === 'audSidebarLogoutBtn') {
            document.getElementById('btnLogout')?.click();
            return;
        }

        if (e.target.id === 'btnLogout') {
            const audPanel = document.getElementById('auditDeskWorkspace');
            if (audPanel) audPanel.style.display = 'none';
        }
    });

    document.addEventListener('change', async (e) => {
        const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') };
        if (e.target.classList.contains('aud-fnd-status-sel')) {
            await fetch('/api/audit/findings/' + e.target.getAttribute('data-fnd-id') + '/status', {
                method: 'PUT', headers, body: JSON.stringify({ status: e.target.value })
            });
            loadAuditDesk();
        } else if (e.target.classList.contains('aud-rec-status-sel')) {
            await fetch('/api/audit/recommendations/' + e.target.getAttribute('data-rec-id') + '/status', {
                method: 'PUT', headers, body: JSON.stringify({ status: e.target.value })
            });
            loadAuditDesk();
        }
    });

    document.addEventListener('submit', async (e) => {
        const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') };
        if (e.target.id === 'audFindingForm') {
            e.preventDefault();
            const res = await fetch('/api/audit/findings', {
                method: 'POST', headers,
                body: JSON.stringify({
                    title: document.getElementById('audFndTitle').value,
                    related_tx_ref: document.getElementById('audFndTxRef').value,
                    category: document.getElementById('audFndCategory').value,
                    risk_level: document.getElementById('audFndRisk').value,
                    description: document.getElementById('audFndDesc').value,
                    evidence_ref: document.getElementById('audFndEvidence').value,
                    recommendation_text: document.getElementById('audFndRec').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('audFndMsg'); if (_el) _el.innerText = res.ok ? 'Finding recorded (' + data.finding_ref + ')!' : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('audFindingModal'); if (_el) _el.style.display = 'none'; } loadAuditDesk(); }, 400);
            }
        } else if (e.target.id === 'audRecommendationForm') {
            e.preventDefault();
            const res = await fetch('/api/audit/recommendations', {
                method: 'POST', headers,
                body: JSON.stringify({
                    related_finding_ref: document.getElementById('audRecFndRef').value,
                    responsible_office: document.getElementById('audRecOffice').value,
                    recommendation: document.getElementById('audRecText').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('audRecMsg'); if (_el) _el.innerText = res.ok ? 'Recommendation issued (' + data.rec_ref + ')!' : data.error; }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('audRecommendationModal'); if (_el) _el.style.display = 'none'; } loadAuditDesk(); }, 400);
            }
        }
    });

    setTimeout(loadAuditDesk, 220);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadAuditDesk, 550));
})();


// =========================================================================
// PRESIDENT'S PANEL CONTROLLER (OVERSIGHT & CONSTITUTIONAL APPROVALS)
// =========================================================================
(function initPresidentExecutivePanel() {
    let presState = {
        cards: {},
        financialSummary: {},
        activitySummary: {},
        welfareSummary: {},
        deptPerformance: [],
        budgets: [],
        activities: [],
        reports: [],
        meetings: [],
        secRecords: [],
        transactions: [],
        decisions: [],
        auditFindings: [],
        activeView: 'overview'
    };

    function formatTzs(v) {
        return 'TZS ' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    function renderPresidentSidebar() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('dynamicSidebarNav');
        if (!token || role !== 'President' || !nav) return;

        const ico = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>';
        const dashIco = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';

        nav.innerHTML = `
            <div class="sidebar-group-label">DASHBOARD</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'overview' ? 'active' : ''}" data-pres-view="overview"><span class="nav-ico">${dashIco}</span><span class="nav-label">President Overview</span></button>
            <div class="sidebar-group-label">LEADERSHIP OVERSIGHT</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'departments' ? 'active' : ''}" data-pres-view="departments"><span class="nav-ico">${ico}</span><span class="nav-label">Department Overview</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'leadership-reports' ? 'active' : ''}" data-pres-view="leadership-reports"><span class="nav-ico">${ico}</span><span class="nav-label">Leadership Reports</span></button>
            <div class="sidebar-group-label">DEPARTMENT MANAGEMENT</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'dept-activities' ? 'active' : ''}" data-pres-view="dept-activities"><span class="nav-ico">${ico}</span><span class="nav-label">Department Activities</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'dept-reports' ? 'active' : ''}" data-pres-view="dept-reports"><span class="nav-ico">${ico}</span><span class="nav-label">Implementation Reports</span></button>
            <div class="sidebar-group-label">APPROVAL MANAGEMENT</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'pending-approvals' ? 'active' : ''}" data-pres-view="pending-approvals"><span class="nav-ico">${ico}</span><span class="nav-label">Pending Approvals</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'budget-approvals' ? 'active' : ''}" data-pres-view="budget-approvals"><span class="nav-ico">${ico}</span><span class="nav-label">Budget Approvals</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'activity-approvals' ? 'active' : ''}" data-pres-view="activity-approvals"><span class="nav-ico">${ico}</span><span class="nav-label">Activity Approvals</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'decisions' ? 'active' : ''}" data-pres-view="decisions"><span class="nav-ico">${ico}</span><span class="nav-label">Official Decisions</span></button>
            <div class="sidebar-group-label">FINANCIAL OVERSIGHT</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'financial-oversight' ? 'active' : ''}" data-pres-view="financial-oversight"><span class="nav-ico">${ico}</span><span class="nav-label">Financial & Budget Oversight</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'audit-oversight' ? 'active' : ''}" data-pres-view="audit-oversight"><span class="nav-ico">${ico}</span><span class="nav-label">Audit Findings Review</span></button>
            <div class="sidebar-group-label">MEETINGS & GOVERNANCE</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'meetings' ? 'active' : ''}" data-pres-view="meetings"><span class="nav-ico">${ico}</span><span class="nav-label">Meetings & Agendas</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'resolutions' ? 'active' : ''}" data-pres-view="resolutions"><span class="nav-ico">${ico}</span><span class="nav-label">Minutes & Resolutions</span></button>
            <div class="sidebar-group-label">WELFARE & MEMBERSHIP</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'welfare' ? 'active' : ''}" data-pres-view="welfare"><span class="nav-ico">${ico}</span><span class="nav-label">Welfare Overview</span></button>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'membership' ? 'active' : ''}" data-pres-view="membership"><span class="nav-ico">${ico}</span><span class="nav-label">Membership Overview</span></button>
            <div class="sidebar-group-label">ACCOUNT</div>
            <button type="button" class="sidebar-link pres-side-nav ${presState.activeView === 'notifications' ? 'active' : ''}" data-pres-view="notifications"><span class="nav-ico">${ico}</span><span class="nav-label">Notifications</span></button>
            <button type="button" class="sidebar-link" data-type="profile"><span class="nav-ico">${ico}</span><span class="nav-label">Account Settings</span></button>
            <button type="button" id="presSidebarLogoutBtn" class="sidebar-link"><span class="nav-ico">${ico}</span><span class="nav-label">Logout</span></button>
        `;
    }

    async function loadPresidentDashboard() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const name = localStorage.getItem('mocusma_name') || 'President';
        const presPanel = document.getElementById('presidentWorkspace');

        if (!presPanel) return;
        if (!token || role !== 'President') {
            presPanel.style.display = 'none';
            return;
        }

        presPanel.style.display = 'flex';
        ['roleMatrixSection', 'generalSecretaryWorkspace', 'treasurerWorkspace', 'ministerWorkspace', 'auditDeskWorkspace', 'welfareWorkspaceSection'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });

        { const _el = document.getElementById('presWelcomeTitle'); if (_el) _el.innerText = 'Welcome, ' + name; }
        renderPresidentSidebar();

        try {
            const res = await fetch('/api/president/executive-dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            presState.cards = data.cards || {};
            presState.financialSummary = data.financialSummary || {};
            presState.activitySummary = data.activitySummary || {};
            presState.welfareSummary = data.welfareSummary || {};
            presState.deptPerformance = data.deptPerformance || [];
            presState.budgets = data.budgets || [];
            presState.activities = data.activities || [];
            presState.reports = data.reports || [];
            presState.meetings = data.meetings || [];
            presState.secRecords = data.secRecords || [];
            presState.transactions = data.transactions || [];
            presState.decisions = data.decisions || [];
            presState.auditFindings = data.auditFindings || [];

            { const _el = document.getElementById('presCardMembers'); if (_el) _el.innerText = presState.cards.totalMembers || 0; }
            { const _el = document.getElementById('presCardDepts'); if (_el) _el.innerText = presState.cards.activeDepartments || 0; }
            { const _el = document.getElementById('presCardPendingApp'); if (_el) _el.innerText = presState.cards.pendingApprovals || 0; }
            { const _el = document.getElementById('presCardActivities'); if (_el) _el.innerText = presState.cards.departmentActivities || 0; }
            { const _el = document.getElementById('presCardPendingRep'); if (_el) _el.innerText = presState.cards.pendingReports || 0; }
            { const _el = document.getElementById('presCardMeetings'); if (_el) _el.innerText = presState.cards.upcomingMeetings || 0; }
            { const _el = document.getElementById('presCardPendingBdg'); if (_el) _el.innerText = presState.cards.pendingBudgetRequests || 0; }
            { const _el = document.getElementById('presCardWelfare'); if (_el) _el.innerText = presState.cards.welfareTotal || 0; }
            { const _el = document.getElementById('presNotifCount'); if (_el) _el.innerText = (presState.cards.pendingApprovals || 0) + (presState.cards.pendingReports || 0); }

            renderPresidentOverview();
            if (presState.activeView !== 'overview') {
                switchPresidentView(presState.activeView, false);
            }
        } catch (e) {}
    }

    function renderPresidentOverview() {
        const deptChartEl = document.getElementById('presChartDeptPerf');
        if (deptChartEl) {
            deptChartEl.innerHTML = presState.deptPerformance.length ? presState.deptPerformance.map(d => {
                const pct = d.total > 0 ? Math.round((d.completed / d.total) * 100) : 0;
                return `<div class="bar-row"><div class="bar-meta"><span>${d.department}</span><strong>${d.completed}/${d.total} (${pct}%)</strong></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:#10b981;"></div></div></div>`;
            }).join('') : '<p style="color:var(--text-muted);">No departmental activity data yet.</p>';
        }

        const fin = presState.financialSummary;
        const finChartEl = document.getElementById('presChartFinance');
        if (finChartEl) {
            finChartEl.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:8px; margin-bottom:10px;">
                    <div style="background:var(--input-bg); padding:8px 10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Total Income</small><strong style="color:#34d399; font-size:0.86rem;">${formatTzs(fin.totalIncome)}</strong></div>
                    <div style="background:var(--input-bg); padding:8px 10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Total Expenditure</small><strong style="color:#f87171; font-size:0.86rem;">${formatTzs(fin.totalExpenditure)}</strong></div>
                    <div style="background:var(--input-bg); padding:8px 10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Approved Budgets</small><strong style="color:#60a5fa; font-size:0.86rem;">${formatTzs(fin.approvedBudgetsTotal)}</strong></div>
                    <div style="background:var(--input-bg); padding:8px 10px; border-radius:10px;"><small style="color:var(--text-muted); display:block;">Available Balance</small><strong style="color:#34d399; font-size:0.86rem;">${formatTzs(fin.availableBalance)}</strong></div>
                </div>
                <div class="bar-row"><div class="bar-meta"><span>Approved Budget Utilisation</span><strong>${fin.budgetUtilisationPct || 0}%</strong></div><div class="bar-track"><div class="bar-fill" style="width:${fin.budgetUtilisationPct || 0}%; background:#3b82f6;"></div></div></div>
            `;
        }

        const act = presState.activitySummary;
        const totAct = Math.max((act.planned || 0) + (act.ongoing || 0) + (act.completed || 0) + (act.delayed || 0), 1);
        document.getElementById('presChartActivities').innerHTML = [
            { label: 'Planned Activities', val: act.planned || 0, color: '#3b82f6' },
            { label: 'Ongoing Activities', val: act.ongoing || 0, color: '#a855f7' },
            { label: 'Completed Activities', val: act.completed || 0, color: '#10b981' },
            { label: 'Delayed / Postponed', val: act.delayed || 0, color: '#ef4444' }
        ].map(r => {
            const pct = Math.round((r.val / totAct) * 100);
            return `<div class="bar-row"><div class="bar-meta"><span>${r.label}</span><strong>${r.val} (${pct}%)</strong></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${r.color};"></div></div></div>`;
        }).join('');

        const wf = presState.welfareSummary;
        const totWf = Math.max(wf.total || 0, 1);
        document.getElementById('presChartWelfare').innerHTML = [
            { label: 'Submitted / Pending', val: wf.pending || 0, color: '#eab308' },
            { label: 'Under Review', val: wf.underReview || 0, color: '#3b82f6' },
            { label: 'Resolved / Referred', val: wf.resolved || 0, color: '#10b981' }
        ].map(r => {
            const pct = Math.round((r.val / totWf) * 100);
            return `<div class="bar-row"><div class="bar-meta"><span>${r.label}</span><strong>${r.val}</strong></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%; background:${r.color};"></div></div></div>`;
        }).join('');

        document.getElementById('presDeptPerformanceTable').innerHTML = presState.deptPerformance.length ? `
            <table class="wf-mgmt-table">
                <thead><tr><th>Department</th><th>Minister</th><th>Activities</th><th>Completed</th><th>Pending</th><th>Action</th></tr></thead>
                <tbody>
                    ${presState.deptPerformance.map(d => `
                        <tr>
                            <td data-label="Department"><strong style="color:var(--emerald-bright);">${d.department}</strong></td>
                            <td data-label="Minister">${d.minister}</td>
                            <td data-label="Activities">${d.total}</td>
                            <td data-label="Completed"><strong style="color:#34d399;">${d.completed}</strong></td>
                            <td data-label="Pending"><strong style="color:#facc15;">${d.pending}</strong></td>
                            <td data-label="Action"><button type="button" class="btn-outline pres-nav-jump" data-pres-view="dept-activities" style="min-height:32px; padding:3px 10px; font-size:0.78rem; border-color:var(--emerald); color:var(--emerald);">Inspect Activities</button></td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        ` : '<p style="color:var(--text-muted); padding:12px;">No departments registered yet.</p>';
    }

    function openConstitutionalApprovalModal(itemType, itemId, relRef, title, dept, summaryHtml, defaultAmt = '') {
        { const _el = document.getElementById('presDecItemType'); if (_el) _el.value = itemType; }
        { const _el = document.getElementById('presDecItemId'); if (_el) _el.value = itemId || ''; }
        { const _el = document.getElementById('presDecRelRef'); if (_el) _el.value = relRef || ''; }
        { const _el = document.getElementById('presDecTitle'); if (_el) _el.value = title || ''; }
        { const _el = document.getElementById('presDecDept'); if (_el) _el.value = dept || 'Executive'; }
        { const _el = document.getElementById('presDecApprovedAmt'); if (_el) _el.value = defaultAmt || ''; }
        { const _el = document.getElementById('presDecComments'); if (_el) _el.value = ''; }
        { const _el = document.getElementById('presDecMsg'); if (_el) _el.innerText = ''; }
        { const _el = document.getElementById('grpPresApprovedAmt'); if (_el) _el.style.display = itemType === 'budget' ? 'block' : 'none'; }
        { const _el = document.getElementById('presApprovalSummaryBox'); if (_el) _el.innerHTML = summaryHtml || ''; }
        { const _el = document.getElementById('presApprovalDetailModal'); if (_el) _el.style.display = 'flex'; }
    }

    function switchPresidentView(viewKey, shouldScroll = true) {
        presState.activeView = viewKey;
        const ovEl = document.getElementById('presOverviewSection');
        const subEl = document.getElementById('presSubmoduleCard');

        document.querySelectorAll('.pres-side-nav').forEach(b => b.classList.toggle('active', b.getAttribute('data-pres-view') === viewKey));

        if (viewKey === 'overview') {
            ovEl.style.display = 'flex';
            subEl.style.display = 'none';
            if (shouldScroll) document.getElementById('presidentWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        ovEl.style.display = 'none';
        subEl.style.display = 'block';

        const meta = {
            departments: ['LEADERSHIP OVERSIGHT', 'All Registered Departments & Performance', 'Monitor departmental execution across MoCUSMA ministries.', '+ Record Official Decision'],
            'dept-activities': ['DEPARTMENT MANAGEMENT', 'Departmental Activities & Proposals', 'Review planned, ongoing, and completed activities submitted by Ministers.', '+ Record Official Decision'],
            'dept-reports': ['DEPARTMENT MANAGEMENT', 'Departmental Implementation Reports', 'Review submitted activity implementation reports and add leadership feedback.', '+ Record Official Decision'],
            'leadership-reports': ['LEADERSHIP OVERSIGHT', 'Leadership & Secretariat Reports', 'Review reports across Ministries, Treasury, Secretariat, and Audit Committee.', '+ Record Official Decision'],
            'pending-approvals': ['APPROVAL MANAGEMENT', 'Pending Constitutional Approvals', 'Budget requests and departmental activities awaiting Presidential decision.', '+ Record Official Decision'],
            'budget-approvals': ['APPROVAL MANAGEMENT', 'Budget Requests Within Presidential Authority', 'Review Treasurer-verified budget requests and issue constitutional approval.', '+ Record Official Decision'],
            'activity-approvals': ['APPROVAL MANAGEMENT', 'Departmental Activity Approvals', 'Review departmental activity plans requiring Presidential authorization.', '+ Record Official Decision'],
            decisions: ['APPROVAL MANAGEMENT', 'Recorded Presidential Decisions', 'Immutable history of constitutional approvals, rejections, and directives.', '+ Record Official Decision'],
            'financial-oversight': ['FINANCIAL OVERSIGHT', 'Authorised Financial & Budget Oversight', 'Read-only financial summary and pending expenditure authorizations.', '+ Record Official Decision'],
            'audit-oversight': ['FINANCIAL OVERSIGHT', 'Audit Committee Findings Review', 'Examine formal findings and recommendations submitted by the Audit Committee.', '+ Record Official Decision'],
            meetings: ['MEETINGS & GOVERNANCE', 'Leadership Meetings & Agendas', 'Official meetings and agendas managed by the General Secretary.', '+ Record Official Decision'],
            resolutions: ['MEETINGS & GOVERNANCE', 'Meeting Minutes & Adopted Resolutions', 'Official governance records and adopted MoCUSMA resolutions.', '+ Record Official Decision'],
            welfare: ['WELFARE OVERSIGHT', 'Welfare Overview (Privacy Protected)', 'Aggregated student welfare service statistics (confidential student identities restricted).', '+ Record Official Decision'],
            membership: ['MEMBERSHIP OVERSIGHT', 'MoCUSMA Membership Overview', 'Active membership count and leadership structure summary.', '+ Record Official Decision'],
            notifications: ['NOTIFICATIONS', 'President Notification Centre', 'Pending budget requests, activity approvals, reports, and audit alerts.', '+ Record Official Decision']
        };

        const m = meta[viewKey] || meta['pending-approvals'];
        { const _el = document.getElementById('presSubKicker'); if (_el) _el.innerText = m[0]; }
        { const _el = document.getElementById('presSubTitle'); if (_el) _el.innerText = m[1]; }
        { const _el = document.getElementById('presSubSubtitle'); if (_el) _el.innerText = m[2]; }
        { const _el = document.getElementById('btnPresPrimaryAction'); if (_el) _el.innerText = m[3]; }

        renderPresidentSubmoduleContent(viewKey);
        if (shouldScroll) setTimeout(() => subEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    function renderPresidentSubmoduleContent(viewKey) {
        const box = document.getElementById('presSubmoduleContent');
        if (!box) return;

        if (viewKey === 'departments') {
            box.innerHTML = document.getElementById('presDeptPerformanceTable').innerHTML;
            return;
        }

        if (viewKey === 'pending-approvals' || viewKey === 'budget-approvals') {
            const list = viewKey === 'pending-approvals'
                ? presState.budgets.filter(b => b.status === 'Forwarded for Approval' || b.status === 'Pending Review')
                : presState.budgets;
            box.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Request ID</th><th>Department</th><th>Purpose</th><th>Amount</th><th>Treasurer Review</th><th>Status</th><th>Decision</th></tr></thead>
                    <tbody>
                        ${list.map(b => `
                            <tr>
                                <td data-label="Request ID"><strong style="color:var(--emerald-bright);">${b.budget_ref}</strong></td>
                                <td data-label="Department"><strong>${b.department}</strong><br><small style="color:var(--text-muted);">By: ${b.requested_by}</small></td>
                                <td data-label="Purpose">${b.purpose}</td>
                                <td data-label="Amount"><strong>${formatTzs(b.requested_amount)}</strong></td>
                                <td data-label="Treasurer Review"><small style="color:var(--text-muted);">${b.treasurer_comments || 'Awaiting/Pending Treasurer note'}</small></td>
                                <td data-label="Status"><span class="feat-cat-pill">${b.status}</span></td>
                                <td data-label="Decision"><button type="button" class="btn open-pres-bdg-decide" data-bdg-id="${b.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem;">Review & Decide</button></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No budget requests awaiting presidential decision.</p>';
            return;
        }

        if (viewKey === 'dept-activities' || viewKey === 'activity-approvals') {
            const list = viewKey === 'activity-approvals'
                ? presState.activities.filter(a => a.president_decision === 'Pending Review')
                : presState.activities;
            box.innerHTML = list.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Activity ID</th><th>Department</th><th>Title & Date</th><th>Est. Budget</th><th>Status</th><th>Action</th></tr></thead>
                    <tbody>
                        ${list.map(a => `
                            <tr>
                                <td data-label="Activity ID"><strong style="color:var(--emerald-bright);">${a.activity_ref}</strong></td>
                                <td data-label="Department">${a.department}</td>
                                <td data-label="Title"><strong>${a.title}</strong><br><small style="color:var(--text-muted);">Planned: ${a.planned_date}</small></td>
                                <td data-label="Est. Budget">${formatTzs(a.estimated_budget)}</td>
                                <td data-label="Status"><span class="feat-cat-pill">${a.status} (${a.president_decision || 'Pending'})</span></td>
                                <td data-label="Action"><button type="button" class="btn-outline open-pres-act-decide" data-act-id="${a.id}" style="min-height:34px; padding:4px 12px; font-size:0.8rem; border-color:var(--emerald); color:var(--emerald);">Review & Decide</button></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No departmental activities recorded yet.</p>';
            return;
        }

        if (viewKey === 'dept-reports' || viewKey === 'leadership-reports') {
            box.innerHTML = presState.reports.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Report Ref</th><th>Department</th><th>Activity</th><th>Date</th><th>Achievements</th><th>Status</th></tr></thead>
                    <tbody>
                        ${presState.reports.map(r => `
                            <tr>
                                <td data-label="Report Ref"><strong style="color:var(--emerald-bright);">${r.report_ref}</strong></td>
                                <td data-label="Department">${r.department}</td>
                                <td data-label="Activity"><strong>${r.activity_title}</strong></td>
                                <td data-label="Date">${r.implementation_date}</td>
                                <td data-label="Achievements"><small style="color:var(--text-muted);">${r.achievements || r.activities_conducted}</small></td>
                                <td data-label="Status"><span class="feat-cat-pill">${r.status}</span></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No departmental implementation reports submitted yet.</p>';
            return;
        }

        if (viewKey === 'decisions') {
            box.innerHTML = presState.decisions.length ? `
                <table class="wf-mgmt-table">
                    <thead><tr><th>Decision ID</th><th>Related Ref</th><th>Subject</th><th>Department</th><th>Decision</th><th>Comments</th></tr></thead>
                    <tbody>
                        ${presState.decisions.map(d => `
                            <tr>
                                <td data-label="Decision ID"><strong style="color:var(--emerald-bright);">${d.decision_ref}</strong></td>
                                <td data-label="Related Ref">${d.related_ref}</td>
                                <td data-label="Subject"><strong>${d.request_title}</strong></td>
                                <td data-label="Department">${d.department}</td>
                                <td data-label="Decision"><span class="feat-cat-pill">${d.decision}</span></td>
                                <td data-label="Comments"><small style="color:var(--text-muted);">${d.comments}</small></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<p style="color:var(--text-muted); padding:14px;">No official presidential decisions recorded yet.</p>';
            return;
        }

        if (viewKey === 'financial-oversight') {
            const fin = presState.financialSummary;
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); gap:12px; margin-bottom:16px;">
                    <div class="ng-panel"><h4>Total Income</h4><strong style="font-size:1.25rem; color:#34d399;">${formatTzs(fin.totalIncome)}</strong></div>
                    <div class="ng-panel"><h4>Total Expenditure</h4><strong style="font-size:1.25rem; color:#f87171;">${formatTzs(fin.totalExpenditure)}</strong></div>
                    <div class="ng-panel"><h4>Available Balance</h4><strong style="font-size:1.25rem; color:#60a5fa;">${formatTzs(fin.availableBalance)}</strong></div>
                    <div class="ng-panel"><h4>Approved Budgets</h4><strong style="font-size:1.25rem; color:#34d399;">${formatTzs(fin.approvedBudgetsTotal)}</strong></div>
                </div>
                <p style="font-size:0.82rem; color:var(--text-muted);">Read-Only Executive Financial Summary. Direct ledger edits remain restricted to the Treasurer under RBAC Separation of Duties.</p>
            `;
            return;
        }

        if (viewKey === 'audit-oversight') {
            box.innerHTML = presState.auditFindings.length ? presState.auditFindings.map(f => `
                <div class="user-row" style="font-size:0.84rem;">
                    <strong style="color:#f87171;">${f.finding_ref} [${f.risk_level} Risk]</strong> ? ${f.title} (${f.related_tx_ref || 'General'})<br>
                    <small style="color:var(--text-muted);">${f.description} ? Recommendation: ${f.recommendation_text} [${f.status}]</small>
                </div>
            `).join('') : '<p style="color:var(--text-muted); padding:14px;">No audit findings reported by the Audit Committee.</p>';
            return;
        }

        if (viewKey === 'meetings' || viewKey === 'resolutions') {
            if (viewKey === 'meetings') {
                box.innerHTML = presState.meetings.length ? presState.meetings.map(m => `
                    <div class="user-row" style="font-size:0.84rem;">
                        <strong style="color:var(--emerald-bright);">${m.meeting_ref} ? ${m.title}</strong><br>
                        <small style="color:var(--text-muted);">${m.meeting_date} at ${m.meeting_time} ? Venue: ${m.venue} [${m.status}]</small>
                    </div>
                `).join('') : '<p style="color:var(--text-muted); padding:14px;">No meetings scheduled by the General Secretary yet.</p>';
            } else {
                const resRecs = presState.secRecords.filter(r => r.module_type === 'resolution' || r.module_type === 'minutes');
                box.innerHTML = resRecs.length ? resRecs.map(r => `
                    <div class="user-row" style="font-size:0.84rem;">
                        <strong style="color:#60a5fa;">${r.ref_number} (${r.module_type.toUpperCase()})</strong> ? ${r.title}<br>
                        <small style="color:var(--text-muted);">Date: ${r.record_date} ? ${r.outcomes_text || r.body_content}</small>
                    </div>
                `).join('') : '<p style="color:var(--text-muted); padding:14px;">No official minutes or resolutions recorded yet.</p>';
            }
            return;
        }

        if (viewKey === 'welfare' || viewKey === 'membership') {
            const wf = presState.welfareSummary;
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); gap:12px;">
                    <div class="ng-panel"><h4>Active Registered Members</h4><strong style="font-size:1.35rem; color:#34d399;">${presState.cards.totalMembers || 0}</strong></div>
                    <div class="ng-panel"><h4>Total Welfare Cases</h4><strong style="font-size:1.35rem; color:#c084fc;">${wf.total || 0}</strong></div>
                    <div class="ng-panel"><h4>Under Welfare Review</h4><strong style="font-size:1.35rem; color:#60a5fa;">${wf.underReview || 0}</strong></div>
                    <div class="ng-panel"><h4>Resolved Welfare Cases</h4><strong style="font-size:1.35rem; color:#34d399;">${wf.resolved || 0}</strong></div>
                </div>
                <p style="margin-top:12px; font-size:0.82rem; color:var(--text-muted);">Privacy Protection Active: Individual confidential student welfare case details are restricted to authorised Welfare Officers unless escalated with formal consent.</p>
            `;
            return;
        }

        if (viewKey === 'notifications') {
            const pendB = presState.budgets.filter(b => b.status === 'Forwarded for Approval' || b.status === 'Pending Review');
            const pendA = presState.activities.filter(a => a.president_decision === 'Pending Review');
            box.innerHTML = `
                ${pendB.map(b => `<div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">Budget Approval</span> <strong>${b.budget_ref}</strong> from ${b.department} (${formatTzs(b.requested_amount)}) awaits Presidential decision.</div>`).join('')}
                ${pendA.map(a => `<div class="user-row"><span class="feat-cat-pill" style="margin-right:8px;">Activity Review</span> <strong>${a.activity_ref}</strong> (${a.title} ? ${a.department}) awaits leadership review.</div>`).join('')}
                ${(!pendB.length && !pendA.length) ? '<p style="color:var(--text-muted); padding:14px;">No urgent presidential notifications pending.</p>' : ''}
            `;
        }
    }

    document.addEventListener('click', (e) => {
        const navBtn = e.target.closest('.pres-side-nav, .pres-nav-jump');
        if (navBtn) {
            const view = navBtn.getAttribute('data-pres-view');
            if (navBtn.closest('#mocusmaSidebar')) {
                document.body.classList.add('sidebar-hidden');
                document.getElementById('mocusmaSidebar')?.classList.remove('open');
                document.getElementById('sidebarBackdrop')?.classList.remove('show');
            }
            if (view) switchPresidentView(view, true);
            return;
        }

        if (e.target.id === 'btnPresBackOverview') {
            switchPresidentView('overview', true);
            return;
        }

        if (e.target.id === 'btnPresRecordDirective' || e.target.id === 'btnPresPrimaryAction') {
            openConstitutionalApprovalModal('directive', '', 'EXEC-DIR', '', 'Executive', '<p style="font-size:0.83rem; color:var(--text-muted);">Record an official constitutional directive or leadership decision.</p>');
            return;
        }

        const bdgBtn = e.target.closest('.open-pres-bdg-decide');
        if (bdgBtn) {
            const bdg = presState.budgets.find(b => String(b.id) === String(bdgBtn.getAttribute('data-bdg-id')));
            if (!bdg) return;
            openConstitutionalApprovalModal(
                'budget', bdg.id, bdg.budget_ref, bdg.purpose, bdg.department,
                `<div style="background:var(--input-bg); border:1px solid var(--border-color); border-radius:12px; padding:12px; font-size:0.84rem; line-height:1.55;">
                    <strong>Request ID:</strong> ${bdg.budget_ref} ? <strong>Submitted By:</strong> ${bdg.requested_by} (${bdg.department})<br>
                    <strong>Requested Amount:</strong> <span style="color:#facc15;">${formatTzs(bdg.requested_amount)}</span> ? <strong>Current Status:</strong> ${bdg.status}<br>
                    <strong>Treasurer Review:</strong> ${bdg.treasurer_comments || 'Pending / Reviewed'}<br>
                    ${bdg.supporting_doc_url ? `<a href="${bdg.supporting_doc_url}" target="_blank" style="color:var(--emerald); text-decoration:underline;">View Supporting Document ?</a>` : ''}
                </div>`,
                bdg.requested_amount
            );
            return;
        }

        const actBtn = e.target.closest('.open-pres-act-decide');
        if (actBtn) {
            const act = presState.activities.find(a => String(a.id) === String(actBtn.getAttribute('data-act-id')));
            if (!act) return;
            openConstitutionalApprovalModal(
                'activity', act.id, act.activity_ref, act.title, act.department,
                `<div style="background:var(--input-bg); border:1px solid var(--border-color); border-radius:12px; padding:12px; font-size:0.84rem; line-height:1.55;">
                    <strong>Activity ID:</strong> ${act.activity_ref} ? <strong>Department:</strong> ${act.department}<br>
                    <strong>Planned Date:</strong> ${act.planned_date} ? <strong>Estimated Budget:</strong> ${formatTzs(act.estimated_budget)}<br>
                    <strong>Description:</strong> ${act.description}
                </div>`
            );
            return;
        }

        if (e.target.id === 'presQuickProfileBtn') {
            document.getElementById('btnOpenProfile')?.click();
            return;
        }

        if (e.target.id === 'presSidebarLogoutBtn') {
            document.getElementById('btnLogout')?.click();
            return;
        }

        if (e.target.id === 'btnLogout') {
            const presPanel = document.getElementById('presidentWorkspace');
            if (presPanel) presPanel.style.display = 'none';
        }
    });

    document.addEventListener('submit', async (e) => {
        if (e.target.id === 'presDecisionForm') {
            e.preventDefault();
            const decision = document.getElementById('presDecAction').value;
            const title = document.getElementById('presDecTitle').value;
            if (!window.confirm('Confirm constitutional action: "' + decision + '" for "' + title + '"?')) return;

            const res = await fetch('/api/president/decide', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') },
                body: JSON.stringify({
                    item_type: document.getElementById('presDecItemType').value,
                    item_id: document.getElementById('presDecItemId').value,
                    related_ref: document.getElementById('presDecRelRef').value,
                    request_title: title,
                    department: document.getElementById('presDecDept').value,
                    decision,
                    approved_amount: document.getElementById('presDecApprovedAmt').value,
                    comments: document.getElementById('presDecComments').value
                })
            });
            const data = await res.json();
            const msg = document.getElementById('presDecMsg');
            if (msg) {
                msg.style.color = res.ok ? '#10b981' : '#ef4444';
                msg.innerText = res.ok ? 'Official decision recorded (' + data.decision_ref + ')!' : (data.error || 'Action blocked.');
            }
            if (res.ok) {
                setTimeout(() => {
                    { const _el = document.getElementById('presApprovalDetailModal'); if (_el) _el.style.display = 'none'; }
                    loadPresidentDashboard();
                }, 450);
            }
        }
    });

    setTimeout(loadPresidentDashboard, 220);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadPresidentDashboard, 550));
})();


// =========================================================================
// MEMBER DASHBOARD CONTROLLER (PERSONAL SERVICES & PRIVACY PROTECTION)
// =========================================================================
(function initMemberServiceDashboard() {
    let memState = {
        profile: {},
        cards: {},
        announcements: [],
        events: [],
        resources: [],
        welfareRequests: [],
        notifications: [],
        publicFinance: {},
        activeView: 'overview',
        resourceCategory: 'All'
    };

    function formatTzs(v) {
        return 'TZS ' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    function renderMemberSidebar() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const nav = document.getElementById('dynamicSidebarNav');
        if (!token || role !== 'Member' || !nav) return;

        const ico = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>';
        const dashIco = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>';

        nav.innerHTML = `
            <div class="sidebar-group-label">DASHBOARD</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'overview' ? 'active' : ''}" data-mem-view="overview"><span class="nav-ico">${dashIco}</span><span class="nav-label">Overview</span></button>

            <div class="sidebar-group-label">MY MEMBERSHIP</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'profile' ? 'active' : ''}" data-mem-view="profile"><span class="nav-ico">${ico}</span><span class="nav-label">My Profile & Details</span></button>
            <button type="button" class="sidebar-link" id="memSideEditProfileBtn"><span class="nav-ico">${ico}</span><span class="nav-label">Update Profile</span></button>

            <div class="sidebar-group-label">ANNOUNCEMENTS</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'announcements' ? 'active' : ''}" data-mem-view="announcements"><span class="nav-ico">${ico}</span><span class="nav-label">Official Announcements</span></button>

            <div class="sidebar-group-label">EVENTS & ACTIVITIES</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'events' ? 'active' : ''}" data-mem-view="events"><span class="nav-ico">${ico}</span><span class="nav-label">Events & Seminars</span></button>

            <div class="sidebar-group-label">ACADEMIC RESOURCES</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'resources' ? 'active' : ''}" data-mem-view="resources"><span class="nav-ico">${ico}</span><span class="nav-label">Learning Resources</span></button>

            <div class="sidebar-group-label">STUDENTS WELFARE</div>
            <button type="button" class="sidebar-link" id="memSideSubmitWelfareBtn"><span class="nav-ico">${ico}</span><span class="nav-label">Submit Welfare Request</span></button>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'welfare' ? 'active' : ''}" data-mem-view="welfare"><span class="nav-ico">${ico}</span><span class="nav-label">My Welfare Requests</span></button>

            <div class="sidebar-group-label">FINANCIAL INFORMATION</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'finance' ? 'active' : ''}" data-mem-view="finance"><span class="nav-ico">${ico}</span><span class="nav-label">Financial Summaries</span></button>

            <div class="sidebar-group-label">FEEDBACK & COMMUNICATION</div>
            <button type="button" class="sidebar-link" id="memSideFeedbackBtn"><span class="nav-ico">${ico}</span><span class="nav-label">Submit Feedback</span></button>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'contact' ? 'active' : ''}" data-mem-view="contact"><span class="nav-ico">${ico}</span><span class="nav-label">Contact MoCUSMA</span></button>

            <div class="sidebar-group-label">NOTIFICATIONS & ACCOUNT</div>
            <button type="button" class="sidebar-link mem-side-nav ${memState.activeView === 'notifications' ? 'active' : ''}" data-mem-view="notifications"><span class="nav-ico">${ico}</span><span class="nav-label">Notifications</span></button>
            <button type="button" class="sidebar-link" data-type="profile"><span class="nav-ico">${ico}</span><span class="nav-label">Account Settings</span></button>
            <button type="button" id="memSidebarLogoutBtn" class="sidebar-link"><span class="nav-ico">${ico}</span><span class="nav-label">Logout</span></button>
        `;
    }

    async function loadMemberDashboard() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        const memPanel = document.getElementById('memberWorkspace');

        if (!memPanel) return;
        if (!token || role !== 'Member') {
            memPanel.style.display = 'none';
            return;
        }

        memPanel.style.display = 'flex';
        ['roleMatrixSection', 'presidentWorkspace', 'auditDeskWorkspace', 'ministerWorkspace', 'treasurerWorkspace', 'generalSecretaryWorkspace', 'welfareWorkspaceSection'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });

        renderMemberSidebar();

        try {
            const res = await fetch('/api/member/dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            memState.profile = data.profile || {};
            memState.cards = data.cards || {};
            memState.announcements = data.announcements || [];
            memState.events = data.events || [];
            memState.resources = data.resources || [];
            memState.welfareRequests = data.welfareRequests || [];
            memState.notifications = data.notifications || [];
            memState.publicFinance = data.publicFinance || {};

            const p = memState.profile;
            const initials = (p.full_name || 'MC').split(' ').map(s => s[0]).join('').slice(0, 2).toUpperCase();
            { const _el = document.getElementById('memWelcomeTitle'); if (_el) _el.innerText = 'Welcome back, ' + (p.full_name || 'Member') + '!'; }
            document.getElementById('memAvatarCircle').innerHTML = p.avatar_url
                ? `<img src="${p.avatar_url}" alt="Avatar" style="width:100%; height:100%; border-radius:50%; object-fit:cover;">`
                : initials;
            { const _el = document.getElementById('memCardFullName'); if (_el) _el.innerText = p.full_name || 'Member'; }
            { const _el = document.getElementById('memCardNoBadge'); if (_el) _el.innerText = p.membership_number || ('MC-2026-' + String(p.id || 1).padStart(5, '0')); }
            { const _el = document.getElementById('memCardStatusBadge'); if (_el) _el.innerHTML = '<i class="st-dot"></i> ' + (p.status || 'Active'); }
            { const _el = document.getElementById('memCardAcademicLine'); if (_el) _el.innerText = (p.programme || 'Health Records and Information Technology') + ' ? ' + (p.year_of_study || 'Year 1') + ' ? ' + (p.academic_institution || 'MoCU'); }
            { const _el = document.getElementById('memCardContactLine'); if (_el) _el.innerText = 'Email: ' + (p.email || '') + ' ? Phone: ' + (p.phone_number || 'Not provided'); }

            { const _el = document.getElementById('memSumStatus'); if (_el) _el.innerText = memState.cards.membershipStatus || 'Active'; }
            { const _el = document.getElementById('memSumAnnouncements'); if (_el) _el.innerText = memState.cards.newAnnouncements || 0; }
            { const _el = document.getElementById('memSumEvents'); if (_el) _el.innerText = memState.cards.upcomingEvents || 0; }
            { const _el = document.getElementById('memSumWelfare'); if (_el) _el.innerText = String(memState.cards.welfareRequests || 0).padStart(2, '0'); }
            { const _el = document.getElementById('memSumResources'); if (_el) _el.innerText = memState.cards.academicResources || 0; }
            { const _el = document.getElementById('memSumNotifs'); if (_el) _el.innerText = memState.cards.notifications || 0; }
            { const _el = document.getElementById('memNotifBadge'); if (_el) _el.innerText = memState.cards.notifications || 0; }

            renderMemberOverview();
            if (memState.activeView !== 'overview') {
                switchMemberView(memState.activeView, false);
            }
        } catch (e) {}
    }

    function renderMemberOverview() {
        const featBox = document.getElementById('memFeaturedAnnouncementBox');
        if (featBox) {
            const topAnn = memState.announcements[0];
            featBox.innerHTML = topAnn ? `
                <div>
                    <span class="feat-cat-pill" style="margin-bottom:8px; display:inline-block;">Official Announcement ? ${topAnn.category || 'General'} ? ${new Date(topAnn.created_at).toLocaleDateString()}</span>
                    <h4 style="font-size:1.05rem; color:var(--text-main); margin-bottom:6px;">${topAnn.title}</h4>
                    <p style="font-size:0.86rem; color:var(--text-muted); margin-bottom:10px;">${(topAnn.content || '').slice(0, 180)}...</p>
                    <button type="button" class="btn-outline open-mem-ann-detail" data-ann-id="${topAnn.id}" style="min-height:32px; padding:4px 12px; font-size:0.78rem; border-color:var(--emerald); color:var(--emerald);">Read More ?</button>
                </div>
            ` : '<p style="color:var(--text-muted);">No official announcements published yet.</p>';
        }

        const evtBox = document.getElementById('memUpcomingEventsBox');
        if (evtBox) {
            evtBox.innerHTML = memState.events.length ? memState.events.slice(0, 3).map(ev => `
                <div class="user-row" style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                    <div>
                        <strong style="color:var(--text-main);">${ev.title}</strong><br>
                        <small style="color:var(--text-muted);">${ev.event_date || 'Upcoming'} ? Venue: ${ev.venue || 'MoCU Campus'}</small>
                    </div>
                    <button type="button" class="btn-outline open-mem-evt-detail" data-evt-id="${ev.id}" style="min-height:30px; padding:3px 10px; font-size:0.76rem; border-color:#3b82f6; color:#60a5fa;">Explore Event</button>
                </div>
            `).join('') : '<p style="color:var(--text-muted);">No upcoming events scheduled yet.</p>';
        }

        const homeNotifBox = document.getElementById('memHomeNotifsBox');
        if (homeNotifBox) {
            const wfHtml = memState.welfareRequests.slice(0, 3).map(w => `
                <div class="user-row" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                    <div><span class="feat-cat-pill" style="margin-right:8px;">Welfare ${w.case_ref}</span> <strong>${w.subject}</strong> (${w.category})</div>
                    <span class="wf-status-pill st-review"><i class="st-dot"></i> ${w.status}</span>
                </div>
            `).join('');
            const notifHtml = memState.notifications.slice(0, 4).map(n => `
                <div class="user-row" style="font-size:0.84rem;">
                    <strong style="color:var(--emerald-bright);">Notice:</strong> ${n.message}
                    <small style="color:var(--text-muted); float:right;">${new Date(n.created_at).toLocaleDateString()}</small>
                </div>
            `).join('');
            homeNotifBox.innerHTML = (wfHtml + notifHtml) || '<p style="color:var(--text-muted); padding:10px;">No recent notifications or welfare updates.</p>';
        }
    }

    function openEditProfileModal() {
        const p = memState.profile;
        { const _el = document.getElementById('memEditName'); if (_el) _el.value = p.full_name || ''; }
        { const _el = document.getElementById('memEditPhone'); if (_el) _el.value = p.phone_number || ''; }
        { const _el = document.getElementById('memEditProgramme'); if (_el) _el.value = p.programme || 'Health Records and Information Technology'; }
        { const _el = document.getElementById('memEditYear'); if (_el) _el.value = p.year_of_study || 'Year 1'; }
        { const _el = document.getElementById('memEditRegNo'); if (_el) _el.value = p.registration_number || ''; }
        { const _el = document.getElementById('memEditAvatar'); if (_el) _el.value = p.avatar_url || ''; }
        { const _el = document.getElementById('memProfileMsg'); if (_el) _el.innerText = ''; }
        { const _el = document.getElementById('memUpdateProfileModal'); if (_el) _el.style.display = 'flex'; }
    }

    function switchMemberView(viewKey, shouldScroll = true) {
        memState.activeView = viewKey;
        const ovEl = document.getElementById('memOverviewSection');
        const subEl = document.getElementById('memSubmoduleCard');

        document.querySelectorAll('.mem-side-nav').forEach(b => b.classList.toggle('active', b.getAttribute('data-mem-view') === viewKey));

        if (viewKey === 'overview') {
            ovEl.style.display = 'flex';
            subEl.style.display = 'none';
            if (shouldScroll) document.getElementById('memberWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        ovEl.style.display = 'none';
        subEl.style.display = 'block';

        const meta = {
            profile: ['MY MEMBERSHIP', 'My Membership Profile & Academic Records', 'Personal, academic, and verified MoCUSMA membership details.', 'Update Permitted Information'],
            announcements: ['ANNOUNCEMENTS', 'Official MoCUSMA Announcements & Notices', 'Verified communications from club leadership and ministries.', '+ Submit Feedback'],
            events: ['EVENTS & ACTIVITIES', 'MoCUSMA Events, Seminars & Tutorials', 'Discover upcoming workshops, seminars, and academic activities.', '+ Submit Feedback'],
            resources: ['ACADEMIC RESOURCES', 'Academic Materials, Tutorials & Past Papers', 'Shared learning materials and revision guides for MoCUSMA members.', '+ Submit Feedback'],
            welfare: ['STUDENTS WELFARE', 'Students Welfare Dashboard & Request Tracking', 'Confidential support portal ? only you and authorised welfare officers can view your cases.', '+ Submit Welfare Request'],
            finance: ['FINANCIAL INFORMATION', 'Approved Member Financial Summaries', 'Published MoCUSMA financial transparency overview (confidential vouchers restricted).', '+ Submit Feedback'],
            contact: ['FEEDBACK & COMMUNICATION', 'Contact MoCUSMA Leadership', 'Official verified communication channels and suggestion box.', '+ Submit Feedback'],
            notifications: ['NOTIFICATIONS', 'Member Notification Centre', 'Official announcements, event reminders, and welfare updates.', '+ Submit Welfare Request']
        };

        const m = meta[viewKey] || meta.announcements;
        { const _el = document.getElementById('memSubKicker'); if (_el) _el.innerText = m[0]; }
        { const _el = document.getElementById('memSubTitle'); if (_el) _el.innerText = m[1]; }
        { const _el = document.getElementById('memSubSubtitle'); if (_el) _el.innerText = m[2]; }
        const actBtn = document.getElementById('btnMemPrimaryAction');
        actBtn.innerText = m[3];
        actBtn.setAttribute('data-mem-act', viewKey);

        renderMemberSubmoduleContent(viewKey);
        if (shouldScroll) setTimeout(() => subEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    function renderMemberSubmoduleContent(viewKey) {
        const box = document.getElementById('memSubmoduleContent');
        if (!box) return;

        if (viewKey === 'profile') {
            const p = memState.profile;
            const regDate = p.created_at ? new Date(p.created_at).toLocaleDateString('en-GB') : '2026';
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:14px; margin-bottom:14px;">
                    <div class="ng-panel">
                        <h4 style="color:var(--emerald-bright); margin-bottom:8px;">Personal Information</h4>
                        <div style="font-size:0.86rem; line-height:1.65;">
                            <strong>Full Name:</strong> ${p.full_name || '?'}<br>
                            <strong>Gender:</strong> ${p.gender || 'Not specified'}<br>
                            <strong>Email Address:</strong> ${p.email || '?'}<br>
                            <strong>Phone Number:</strong> ${p.phone_number || 'Not set'}
                        </div>
                    </div>
                    <div class="ng-panel">
                        <h4 style="color:#60a5fa; margin-bottom:8px;">Academic Information</h4>
                        <div style="font-size:0.86rem; line-height:1.65;">
                            <strong>Academic Institution:</strong> ${p.academic_institution || 'MoCU'}<br>
                            <strong>Academic Unit:</strong> ${p.academic_unit || 'Department of Health Systems Management'}<br>
                            <strong>Programme:</strong> ${p.programme || '?'}<br>
                            <strong>Year of Study:</strong> ${p.year_of_study || '?'}<br>
                            <strong>Registration No.:</strong> ${p.registration_number || 'Not provided'}
                        </div>
                    </div>
                    <div class="ng-panel">
                        <h4 style="color:#facc15; margin-bottom:8px;">Membership Credentials (Protected)</h4>
                        <div style="font-size:0.86rem; line-height:1.65;">
                            <strong>Membership Number:</strong> ${p.membership_number || '?'}<br>
                            <strong>Registration Date:</strong> ${regDate}<br>
                            <strong>Membership Status:</strong> ${p.status || 'Active'}<br>
                            <strong>Verification Status:</strong> ${p.verification_status || 'Verified'}
                        </div>
                    </div>
                </div>
                <div style="display:flex; gap:10px; flex-wrap:wrap;">
                    <button type="button" id="btnOpenMemCorrModal" class="btn-outline" style="border-color:#eab308; color:#facc15;">Request Correction of Protected Information</button>
                </div>
            `;
            return;
        }

        if (viewKey === 'announcements') {
            box.innerHTML = memState.announcements.length ? `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:14px;">
                    ${memState.announcements.map(a => `
                        <div class="ng-panel" style="display:flex; flex-direction:column; justify-content:space-between; gap:10px;">
                            <div>
                                <div style="display:flex; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                                    <span class="feat-cat-pill">${a.category || 'Official Notice'}</span>
                                    <small style="color:var(--text-muted);">${new Date(a.created_at).toLocaleDateString()}</small>
                                </div>
                                <h4 style="margin-top:8px; color:var(--text-main);">${a.title}</h4>
                                <p style="font-size:0.84rem; color:var(--text-muted); margin-top:4px;">${(a.content || '').slice(0, 140)}...</p>
                            </div>
                            <button type="button" class="btn-outline open-mem-ann-detail" data-ann-id="${a.id}" style="min-height:32px; font-size:0.78rem; border-color:var(--emerald); color:var(--emerald);">Read More</button>
                        </div>
                    `).join('')}
                </div>
            ` : '<p style="color:var(--text-muted); padding:14px;">No official announcements published yet.</p>';
            return;
        }

        if (viewKey === 'events') {
            box.innerHTML = memState.events.length ? `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:14px;">
                    ${memState.events.map(ev => `
                        <div class="ng-panel" style="display:flex; flex-direction:column; justify-content:space-between; gap:10px;">
                            <div>
                                <span class="feat-cat-pill">${ev.event_date || 'Upcoming'}</span>
                                <h4 style="margin-top:8px; color:var(--text-main);">${ev.title}</h4>
                                <p style="font-size:0.83rem; color:var(--text-muted); margin-top:4px;">Venue: ${ev.venue || 'MoCU Campus'}</p>
                                <p style="font-size:0.82rem; color:var(--text-muted); margin-top:4px;">${(ev.description || '').slice(0, 110)}...</p>
                            </div>
                            <button type="button" class="btn-outline open-mem-evt-detail" data-evt-id="${ev.id}" style="min-height:32px; font-size:0.78rem; border-color:#3b82f6; color:#60a5fa;">Explore Event</button>
                        </div>
                    `).join('')}
                </div>
            ` : '<p style="color:var(--text-muted); padding:14px;">No events scheduled yet.</p>';
            return;
        }

        if (viewKey === 'resources') {
            const cats = ['All', 'Lecture Materials', 'Learning Resources', 'Tutorials', 'Past Papers', 'Academic Notices', 'Other Resources'];
            const filtered = memState.resourceCategory === 'All'
                ? memState.resources
                : memState.resources.filter(r => (r.category || '').toLowerCase() === memState.resourceCategory.toLowerCase());

            box.innerHTML = `
                <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:14px;">
                    ${cats.map(c => `<button type="button" class="btn-outline mem-res-cat-btn" data-rcat="${c}" style="min-height:30px; padding:3px 10px; font-size:0.76rem; ${memState.resourceCategory === c ? 'background:var(--emerald); color:#fff; border-color:var(--emerald);' : ''}">${c}</button>`).join('')}
                </div>
                ${filtered.length ? `
                    <table class="wf-mgmt-table">
                        <thead><tr><th>Resource Title</th><th>Category</th><th>Upload Date</th><th>Access</th></tr></thead>
                        <tbody>
                            ${filtered.map(r => `
                                <tr>
                                    <td data-label="Title"><strong>${r.title}</strong><br><small style="color:var(--text-muted);">${r.description || ''}</small></td>
                                    <td data-label="Category"><span class="feat-cat-pill">${r.category || 'Academic'}</span></td>
                                    <td data-label="Upload Date">${new Date(r.created_at).toLocaleDateString()}</td>
                                    <td data-label="Access">${r.file_url ? `<a href="${r.file_url}" target="_blank" class="btn" style="min-height:32px; padding:4px 12px; font-size:0.78rem;">View / Download</a>` : 'Available'}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                ` : '<p style="color:var(--text-muted); padding:14px;">No academic resources found in this category.</p>'}
            `;
            return;
        }

        if (viewKey === 'welfare') {
            const allWf = memState.welfareRequests;
            const cSub = allWf.filter(w => w.status === 'Submitted').length;
            const cRev = allWf.filter(w => w.status === 'Under Review').length;
            const cPrg = allWf.filter(w => w.status === 'In Progress').length;
            const cRes = allWf.filter(w => w.status === 'Resolved' || w.status === 'Closed').length;

            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:10px; margin-bottom:16px;">
                    <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Total Requests</small><div style="font-size:1.3rem; font-weight:800; color:#c084fc;">${allWf.length}</div></div>
                    <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Submitted</small><div style="font-size:1.3rem; font-weight:800; color:#facc15;">${cSub}</div></div>
                    <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Under Review</small><div style="font-size:1.3rem; font-weight:800; color:#60a5fa;">${cRev}</div></div>
                    <div class="kpi-card" style="padding:12px;"><small class="kpi-label">In Progress</small><div style="font-size:1.3rem; font-weight:800; color:#a855f7;">${cPrg}</div></div>
                    <div class="kpi-card" style="padding:12px;"><small class="kpi-label">Resolved</small><div style="font-size:1.3rem; font-weight:800; color:#34d399;">${cRes}</div></div>
                </div>
                ${allWf.length ? `
                    <table class="wf-mgmt-table">
                        <thead><tr><th>Tracking ID</th><th>Category</th><th>Subject</th><th>Date</th><th>Status</th><th>Welfare Officer Response</th></tr></thead>
                        <tbody>
                            ${allWf.map(w => `
                                <tr>
                                    <td data-label="Tracking ID"><strong style="color:var(--emerald-bright);">${w.case_ref}</strong></td>
                                    <td data-label="Category">${w.category}</td>
                                    <td data-label="Subject"><strong>${w.subject}</strong></td>
                                    <td data-label="Date">${new Date(w.created_at).toLocaleDateString()}</td>
                                    <td data-label="Status"><span class="wf-status-pill st-review"><i class="st-dot"></i> ${w.status}</span></td>
                                    <td data-label="Response"><small style="color:var(--text-muted);">${w.resolution_notes || 'Under confidential review by Welfare Desk'}</small></td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                ` : '<p style="color:var(--text-muted); padding:14px;">You have not submitted any confidential welfare requests yet.</p>'}
            `;
            return;
        }

        if (viewKey === 'finance') {
            const fin = memState.publicFinance;
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:12px; margin-bottom:16px;">
                    <div class="ng-panel"><h4>Total Approved Income</h4><strong style="font-size:1.2rem; color:#34d399;">${formatTzs(fin.totalIncome)}</strong></div>
                    <div class="ng-panel"><h4>Total Approved Expenditure</h4><strong style="font-size:1.2rem; color:#f87171;">${formatTzs(fin.totalExpenditure)}</strong></div>
                    <div class="ng-panel"><h4>Available Club Balance</h4><strong style="font-size:1.2rem; color:#60a5fa;">${formatTzs(fin.availableBalance)}</strong></div>
                </div>
                <h4 style="font-size:0.95rem; color:var(--emerald); margin-bottom:8px;">Approved Departmental Budget Allocations</h4>
                ${(fin.approvedAllocations || []).length ? fin.approvedAllocations.map(a => `
                    <div class="user-row" style="display:flex; justify-content:space-between; font-size:0.85rem;">
                        <div><strong>${a.department}</strong> ? ${a.purpose}</div>
                        <strong style="color:var(--emerald-bright);">${formatTzs(a.approved_amount)}</strong>
                    </div>
                `).join('') : '<p style="color:var(--text-muted); font-size:0.84rem;">No departmental budget allocations published yet.</p>'}
            `;
            return;
        }

        if (viewKey === 'contact') {
            box.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px;">
                    <div class="ng-panel"><h4>Official MoCUSMA Secretariat</h4><p style="font-size:0.85rem; color:var(--text-muted); margin-top:6px;">Email: mocusma@mocu.ac.tz<br>Location: Moshi Co-operative University (MoCU), Moshi, Tanzania</p></div>
                    <div class="ng-panel"><h4>Students Welfare Desk</h4><p style="font-size:0.85rem; color:var(--text-muted); margin-top:6px;">Confidential Support: Use the in-platform <strong>Submit Welfare Request</strong> form for private academic or social support.</p></div>
                </div>
            `;
            return;
        }

        if (viewKey === 'notifications') {
            box.innerHTML = memState.notifications.length ? memState.notifications.map(n => `
                <div class="user-row" style="display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:0.85rem;">
                    <div><strong style="color:var(--emerald-bright);">Notification:</strong> ${n.message} <small style="color:var(--text-muted);">(${new Date(n.created_at).toLocaleDateString()})</small></div>
                    ${!n.is_read ? `<button type="button" class="btn-outline mem-mark-notif-read" data-nid="${n.id}" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Mark Read</button>` : '<span style="color:var(--text-muted); font-size:0.75rem;">Read</span>'}
                </div>
            `).join('') : '<p style="color:var(--text-muted); padding:14px;">No notifications yet.</p>';
        }
    }

    document.addEventListener('click', async (e) => {
        const navBtn = e.target.closest('.mem-side-nav, .mem-nav-jump');
        if (navBtn) {
            const view = navBtn.getAttribute('data-mem-view');
            if (navBtn.closest('#mocusmaSidebar')) {
                document.body.classList.add('sidebar-hidden');
                document.getElementById('mocusmaSidebar')?.classList.remove('open');
                document.getElementById('sidebarBackdrop')?.classList.remove('show');
            }
            if (view) switchMemberView(view, true);
            return;
        }

        if (e.target.id === 'btnMemBackOverview') {
            switchMemberView('overview', true);
            return;
        }

        if (e.target.id === 'btnOpenMemUpdateProfile' || e.target.id === 'memSideEditProfileBtn') {
            openEditProfileModal();
            return;
        }

        if (e.target.id === 'btnOpenMemCorrModal') {
            { const _el = document.getElementById('memCorrMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('memCorrectionModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnMemQuickWelfare' || e.target.id === 'memSideSubmitWelfareBtn') {
            { const _el = document.getElementById('memWfMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('memWelfareSubmitModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnMemQuickFeedback' || e.target.id === 'memSideFeedbackBtn') {
            { const _el = document.getElementById('memFdbMsg'); if (_el) _el.innerText = ''; }
            { const _el = document.getElementById('memFeedbackModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'btnMemPrimaryAction') {
            const act = e.target.getAttribute('data-mem-act');
            if (act === 'profile') openEditProfileModal();
            else if (act === 'welfare' || act === 'notifications') { const _el = document.getElementById('memWelfareSubmitModal'); if (_el) _el.style.display = 'flex'; }
            else { const _el = document.getElementById('memFeedbackModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        const rcatBtn = e.target.closest('.mem-res-cat-btn');
        if (rcatBtn) {
            memState.resourceCategory = rcatBtn.getAttribute('data-rcat');
            renderMemberSubmoduleContent('resources');
            return;
        }

        const readNotifBtn = e.target.closest('.mem-mark-notif-read');
        if (readNotifBtn) {
            await fetch('/api/member/notifications/' + readNotifBtn.getAttribute('data-nid') + '/read', {
                method: 'PUT',
                headers: { 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') }
            });
            loadMemberDashboard();
            return;
        }

        const annBtn = e.target.closest('.open-mem-ann-detail');
        if (annBtn) {
            const ann = memState.announcements.find(a => String(a.id) === String(annBtn.getAttribute('data-ann-id')));
            if (!ann) return;
            { const _el = document.getElementById('memReaderTitle'); if (_el) _el.innerText = ann.title; }
            document.getElementById('memReaderBody').innerHTML = `
                <span class="feat-cat-pill" style="margin-bottom:10px; display:inline-block;">${ann.category || 'Official Announcement'} ? Published: ${new Date(ann.created_at).toLocaleDateString()}</span>
                <p style="white-space:pre-line; color:var(--text-main);">${ann.content}</p>
            `;
            { const _el = document.getElementById('memDetailReaderModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        const evtBtn = e.target.closest('.open-mem-evt-detail');
        if (evtBtn) {
            const ev = memState.events.find(x => String(x.id) === String(evtBtn.getAttribute('data-evt-id')));
            if (!ev) return;
            { const _el = document.getElementById('memReaderTitle'); if (_el) _el.innerText = ev.title; }
            document.getElementById('memReaderBody').innerHTML = `
                <p><strong>Date:</strong> ${ev.event_date || 'TBA'} ? <strong>Venue:</strong> ${ev.venue || 'MoCU Campus'}</p>
                <p style="margin-top:10px; white-space:pre-line; color:var(--text-main);">${ev.description || 'Details provided by organising ministry.'}</p>
            `;
            { const _el = document.getElementById('memDetailReaderModal'); if (_el) _el.style.display = 'flex'; }
            return;
        }

        if (e.target.id === 'memSidebarLogoutBtn') {
            document.getElementById('btnLogout')?.click();
            return;
        }

        if (e.target.id === 'btnLogout') {
            const memPanel = document.getElementById('memberWorkspace');
            if (memPanel) memPanel.style.display = 'none';
        }
    });

    document.addEventListener('submit', async (e) => {
        const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('mocusma_token') };

        if (e.target.id === 'memProfileUpdateForm') {
            e.preventDefault();
            const res = await fetch('/api/member/profile', {
                method: 'PUT', headers,
                body: JSON.stringify({
                    full_name: document.getElementById('memEditName').value,
                    phone_number: document.getElementById('memEditPhone').value,
                    programme: document.getElementById('memEditProgramme').value,
                    year_of_study: document.getElementById('memEditYear').value,
                    registration_number: document.getElementById('memEditRegNo').value,
                    avatar_url: document.getElementById('memEditAvatar').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('memProfileMsg'); if (_el) _el.innerText = res.ok ? 'Profile updated!' : (data.error || 'Update failed.'); }
            if (res.ok) {
                localStorage.setItem('mocusma_name', data.full_name);
                setTimeout(() => { { const _el = document.getElementById('memUpdateProfileModal'); if (_el) _el.style.display = 'none'; } loadMemberDashboard(); }, 400);
            }
        } else if (e.target.id === 'memCorrectionForm') {
            e.preventDefault();
            const res = await fetch('/api/member/correction-request', {
                method: 'POST', headers,
                body: JSON.stringify({
                    field_name: document.getElementById('memCorrField').value,
                    requested_value: document.getElementById('memCorrValue').value,
                    reason: document.getElementById('memCorrReason').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('memCorrMsg'); if (_el) _el.innerText = res.ok ? 'Correction request submitted (' + data.request_ref + ')!' : (data.error || 'Failed.'); }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('memCorrectionModal'); if (_el) _el.style.display = 'none'; } }, 450);
            }
        } else if (e.target.id === 'memWelfareForm') {
            e.preventDefault();
            const res = await fetch('/api/welfare/cases', {
                method: 'POST', headers,
                body: JSON.stringify({
                    category: document.getElementById('memWfCategory').value,
                    subject: document.getElementById('memWfSubject').value,
                    description: document.getElementById('memWfDesc').value,
                    supporting_doc_url: document.getElementById('memWfDocUrl').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('memWfMsg'); if (_el) _el.innerText = res.ok ? 'Confidential request submitted (' + (data.case_ref || 'MW-2026') + ')!' : (data.error || 'Submission failed.'); }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('memWelfareSubmitModal'); if (_el) _el.style.display = 'none'; } loadMemberDashboard(); }, 450);
            }
        } else if (e.target.id === 'memFeedbackForm') {
            e.preventDefault();
            const res = await fetch('/api/member/feedback', {
                method: 'POST', headers,
                body: JSON.stringify({
                    category: document.getElementById('memFdbCategory').value,
                    subject: document.getElementById('memFdbSubject').value,
                    message: document.getElementById('memFdbMessage').value,
                    attachment_url: document.getElementById('memFdbAttach').value
                })
            });
            const data = await res.json();
            { const _el = document.getElementById('memFdbMsg'); if (_el) _el.innerText = res.ok ? 'Feedback received (' + data.feedback_ref + ')!' : (data.error || 'Submission failed.'); }
            if (res.ok) {
                e.target.reset();
                setTimeout(() => { { const _el = document.getElementById('memFeedbackModal'); if (_el) _el.style.display = 'none'; } }, 450);
            }
        }
    });

    setTimeout(loadMemberDashboard, 220);
    document.getElementById('loginForm')?.addEventListener('submit', () => setTimeout(loadMemberDashboard, 550));
})();


// =========================================================================
// LIGHTWEIGHT UI HELPERS (NO OBSERVERS, NO LOOPS, 100% NATIVE SCROLL)
// =========================================================================
(function initLightweightUi() {
    const KEY = 'mocusma_theme_mode';
    const pref = localStorage.getItem(KEY) || 'light';
    const resolved = pref === 'system'
        ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : pref;
    document.documentElement.setAttribute('data-theme', resolved);

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations()
            .then(regs => regs.forEach(r => r.unregister()))
            .catch(() => {});
    }

    const topBtn = document.createElement('button');
    topBtn.id = 'mcBackToTopBtn';
    topBtn.type = 'button';
    topBtn.title = 'Back to top';
    topBtn.innerHTML = '&#8593;';
    topBtn.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    document.body.appendChild(topBtn);

    window.addEventListener('scroll', () => {
        topBtn.classList.toggle('visible', window.scrollY > 320);
    }, { passive: true });
})();



// =========================================================================
// VICE PRESIDENT DASHBOARD CONTROLLER (RBAC-BOUNDED DELEGATED OVERSIGHT)
// =========================================================================
(function initVicePresidentWorkspace() {
    let vpState = { delegations: [], reports: [], notifications: [], authorized_presidential_records: [] };

    function renderVpSidebar() {
        const nav = document.getElementById('dynamicSidebarNav');
        if (!nav) return;
        nav.innerHTML = `
            <div class="sidebar-group-label">VICE PRESIDENT OFFICE</div>
            <button type="button" class="sidebar-link active" data-vp-view="dashboard">Dashboard</button>
            <button type="button" class="sidebar-link" data-vp-view="presidential-support">Presidential Support</button>
            <button type="button" class="sidebar-link" data-vp-view="delegated">Delegated Responsibilities</button>
            <button type="button" class="sidebar-link" data-vp-view="tasks">Task Management</button>
            <button type="button" class="sidebar-link" data-vp-view="reports">Reports</button>
            <div class="sidebar-group-label">ACCOUNT &amp; ALERTS</div>
            <button type="button" class="sidebar-link" data-vp-view="notifications">Notifications</button>
            <button type="button" class="sidebar-link" id="vpSideAccountBtn">Account Settings</button>
            <button type="button" class="sidebar-link" id="vpSideLogoutBtn">Logout</button>
        `;
    }

    function renderDelegationsTable(list) {
        if (!list || list.length === 0) {
            return '<p style="color:var(--text-muted); padding:10px 0;">No formally delegated responsibilities assigned yet.</p>';
        }
        return `
            <table class="wf-mgmt-table">
                <thead>
                    <tr>
                        <th>Ref</th>
                        <th>Responsibility</th>
                        <th>Category</th>
                        <th>Priority</th>
                        <th>Authority Scope</th>
                        <th>Status</th>
                        <th>Action</th>
                    </tr>
                </thead>
                <tbody>
                    ${list.map(d => `
                        <tr>
                            <td><strong>${d.delegation_ref}</strong></td>
                            <td>
                                <strong>${d.title}</strong><br>
                                <small style="color:var(--text-muted);">${d.instructions}</small>
                            </td>
                            <td>${d.category}</td>
                            <td><span class="feat-cat-pill">${d.priority}</span></td>
                            <td>
                                ${d.can_approve_on_behalf ? '<span class="wf-status-pill">Approval Authorized</span>' : '<span style="font-size:0.78rem; color:var(--text-muted);">Execution &amp; Reporting Only</span>'}
                            </td>
                            <td><span class="wf-status-pill">${d.status}</span></td>
                            <td>
                                <button type="button" class="btn-outline open-vp-task-btn" data-id="${d.id}" style="padding:5px 10px; min-height:34px; font-size:0.8rem;">Update / Manage</button>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }

    function renderReportsTable(reports) {
        if (!reports || reports.length === 0) {
            return '<p style="color:var(--text-muted); padding:10px 0;">No progress reports submitted yet.</p>';
        }
        return `
            <table class="wf-mgmt-table">
                <thead>
                    <tr>
                        <th>Report Ref</th>
                        <th>Title</th>
                        <th>Delegation Ref</th>
                        <th>Summary</th>
                        <th>Status</th>
                    </tr>
                </thead>
                <tbody>
                    ${reports.map(r => `
                        <tr>
                            <td><strong>${r.report_ref}</strong></td>
                            <td><strong>${r.title}</strong></td>
                            <td>${r.delegation_ref || 'General Support'}</td>
                            <td>${r.summary}</td>
                            <td><span class="wf-status-pill">${r.president_review_status}</span></td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }

    async function loadVicePresidentDashboard() {
        const token = localStorage.getItem('mocusma_token');
        const role = localStorage.getItem('mocusma_role');
        if (!token || role !== 'Vice President') return;

        // Hide other role workspaces & show Vice President workspace cleanly
        ['memberWorkspace', 'presidentWorkspace', 'auditDeskWorkspace', 'ministerWorkspace', 'treasurerWorkspace', 'generalSecretaryWorkspace', 'welfareWorkspaceSection', 'roleMatrixSection'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
        const vpSec = document.getElementById('vicePresidentWorkspace');
        if (vpSec) vpSec.style.display = 'flex';

        const vpName = localStorage.getItem('mocusma_name') || 'Vice President';
        const titleEl = document.getElementById('vpWelcomeTitle');
        if (titleEl) titleEl.textContent = 'Welcome, ' + vpName;

        renderVpSidebar();

        try {
            const res = await fetch('/api/vp/dashboard', {
                headers: { 'Authorization': 'Bearer ' + token }
            });
            if (!res.ok) return;
            const data = await res.json();
            vpState = data;

            { const _el = document.getElementById('vpCardAssigned'); if (_el) _el.textContent = data.summary.assigned_responsibilities; }
            { const _el = document.getElementById('vpCardPending'); if (_el) _el.textContent = data.summary.pending_tasks; }
            { const _el = document.getElementById('vpCardCompleted'); if (_el) _el.textContent = data.summary.completed_tasks; }
            { const _el = document.getElementById('vpCardMatters'); if (_el) _el.textContent = data.summary.pending_matters; }
            { const _el = document.getElementById('vpNotifCount'); if (_el) _el.textContent = (data.notifications || []).length; }

            { const _el = document.getElementById('vpOverviewDelegationsTable'); if (_el) _el.innerHTML = renderDelegationsTable(data.delegations); }
            { const _el = document.getElementById('vpOverviewReportsTable'); if (_el) _el.innerHTML = renderReportsTable(data.reports); }
        } catch (err) {
            console.error('VP Dashboard load error:', err);
        }
    }

    function openVpView(view) {
        const overview = document.getElementById('vpOverviewSection');
        const subCard = document.getElementById('vpSubmoduleCard');
        const subTitle = document.getElementById('vpSubTitle');
        const subSub = document.getElementById('vpSubSubtitle');
        const subBody = document.getElementById('vpSubmoduleContent');

        document.querySelectorAll('#dynamicSidebarNav .sidebar-link').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-vp-view') === view);
        });

        if (view === 'dashboard') {
            if (overview) overview.style.display = 'flex';
            if (subCard) subCard.style.display = 'none';
            return;
        }

        if (overview) overview.style.display = 'none';
        if (subCard) subCard.style.display = 'block';

        if (view === 'presidential-support') {
            subTitle.textContent = 'Presidential Support';
            subSub.textContent = 'Assisting the President on assigned executive matters and authorized records.';
            const supportList = vpState.delegations.filter(d => d.category === 'Presidential Support');
            const authRecs = vpState.authorized_presidential_records || [];
            subBody.innerHTML = `
                <h4 style="margin-bottom:10px;">Assigned Presidential Support Duties</h4>
                ${renderDelegationsTable(supportList)}
                <h4 style="margin:20px 0 10px;">Authorized Presidential Records</h4>
                ${authRecs.length > 0
                    ? authRecs.map(r => `<div class="user-row"><strong>${r.decision_ref}: ${r.request_title}</strong> &mdash; <span class="wf-status-pill">${r.decision}</span><br><small>${r.comments}</small></div>`).join('')
                    : '<p style="color:var(--text-muted);">Restricted presidential records remain protected unless explicitly authorized by the President for a delegated duty.</p>'}
            `;
        } else if (view === 'delegated') {
            subTitle.textContent = 'Delegated Responsibilities';
            subSub.textContent = 'All duties formally assigned by the President within constitutional boundaries.';
            subBody.innerHTML = renderDelegationsTable(vpState.delegations);
        } else if (view === 'tasks') {
            subTitle.textContent = 'Task Management';
            subSub.textContent = 'Monitor progress of pending, active, and completed delegated responsibilities.';
            subBody.innerHTML = renderDelegationsTable(vpState.delegations);
        } else if (view === 'reports') {
            subTitle.textContent = 'Progress & Outcome Reports';
            subSub.textContent = 'Submit and track formal reports communicated to the President.';
            subBody.innerHTML = renderReportsTable(vpState.reports);
        } else if (view === 'notifications') {
            subTitle.textContent = 'Official System Notifications';
            subSub.textContent = 'Notifications regarding new presidential delegations and system updates.';
            subBody.innerHTML = (vpState.notifications || []).length
                ? vpState.notifications.map(n => `<div class="user-row">${n.message} <small style="color:var(--text-muted);">(${new Date(n.created_at).toLocaleDateString()})</small></div>`).join('')
                : '<p style="color:var(--text-muted);">No new notifications.</p>';
        }
    }

    document.addEventListener('click', (e) => {
        const viewBtn = e.target.closest('[data-vp-view]');
        if (viewBtn && localStorage.getItem('mocusma_role') === 'Vice President') {
            openVpView(viewBtn.getAttribute('data-vp-view'));
            document.getElementById('mocusmaSidebar')?.classList.remove('open');
        }

        if (e.target.id === 'btnVpBackOverview') openVpView('dashboard');

        if (e.target.id === 'btnVpOpenNewReport' || e.target.id === 'btnVpPrimaryAction') {
            { const _el = document.getElementById('vpReportModal'); if (_el) _el.style.display = 'flex'; }
        }

        if (e.target.id === 'vpQuickProfileBtn' || e.target.id === 'vpSideAccountBtn') {
            document.getElementById('btnOpenProfile')?.click();
        }

        if (e.target.id === 'vpSideLogoutBtn') {
            document.getElementById('btnLogout')?.click();
        }

        const taskBtn = e.target.closest('.open-vp-task-btn');
        if (taskBtn) {
            const id = Number(taskBtn.getAttribute('data-id'));
            const item = vpState.delegations.find(d => d.id === id);
            if (item) {
                { const _el = document.getElementById('vpTaskEditId'); if (_el) _el.value = item.id; }
                { const _el = document.getElementById('vpTaskStatus'); if (_el) _el.value = item.status; }
                { const _el = document.getElementById('vpTaskNotes'); if (_el) _el.value = item.progress_notes || ''; }
                document.getElementById('vpTaskDetailSummary').innerHTML = `
                    <strong>${item.delegation_ref}: ${item.title}</strong>
                    <p style="font-size:0.85rem; color:var(--text-muted); margin-top:4px;">${item.instructions}</p>
                `;
                const authGrp = document.getElementById('vpApproveBehalfGroup');
                if (authGrp) authGrp.style.display = item.can_approve_on_behalf ? 'block' : 'none';
                { const _el = document.getElementById('vpTaskActionModal'); if (_el) _el.style.display = 'flex'; }
            }
        }
    });

    document.getElementById('vpTaskUpdateForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = document.getElementById('vpTaskEditId').value;
        const msg = document.getElementById('vpTaskMsg');
        const token = localStorage.getItem('mocusma_token');
        const res = await fetch('/api/vp/delegations/' + id, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({
                status: document.getElementById('vpTaskStatus').value,
                progress_notes: document.getElementById('vpTaskNotes').value.trim(),
                approve_on_behalf: document.getElementById('vpApproveOnBehalfCheck')?.checked || false
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? 'Delegated responsibility updated successfully!' : (data.error || 'Update failed.');
        if (res.ok) {
            setTimeout(() => {
                { const _el = document.getElementById('vpTaskActionModal'); if (_el) _el.style.display = 'none'; }
                msg.innerText = '';
                loadVicePresidentDashboard();
            }, 700);
        }
    });

    document.getElementById('vpReportForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('vpRepMsg');
        const token = localStorage.getItem('mocusma_token');
        const res = await fetch('/api/vp/reports', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({
                delegation_ref: document.getElementById('vpRepDelegationRef').value.trim(),
                title: document.getElementById('vpRepTitle').value.trim(),
                summary: document.getElementById('vpRepSummary').value.trim(),
                outcomes: document.getElementById('vpRepOutcomes').value.trim(),
                recommendations: document.getElementById('vpRepRecommendations').value.trim()
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? 'Progress report submitted to President (' + data.report_ref + ')!' : (data.error || 'Failed to submit report.');
        if (res.ok) {
            document.getElementById('vpReportForm')?.reset();
            setTimeout(() => {
                { const _el = document.getElementById('vpReportModal'); if (_el) _el.style.display = 'none'; }
                msg.innerText = '';
                loadVicePresidentDashboard();
            }, 800);
        }
    });

    document.getElementById('presDelegateVpForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('delVpMsg');
        const token = localStorage.getItem('mocusma_token');
        const res = await fetch('/api/vp/delegate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({
                title: document.getElementById('delVpTitle').value.trim(),
                category: document.getElementById('delVpCategory').value,
                priority: document.getElementById('delVpPriority').value,
                due_date: document.getElementById('delVpDueDate').value,
                instructions: document.getElementById('delVpInstructions').value.trim(),
                can_approve_on_behalf: document.getElementById('delVpCanApprove').checked,
                can_view_restricted_presidential: document.getElementById('delVpCanViewRestricted').checked
            })
        });
        const data = await res.json();
        msg.style.color = res.ok ? '#10b981' : '#ef4444';
        msg.innerText = res.ok ? 'Delegation issued (' + data.delegation_ref + ')!' : (data.error || 'Failed to delegate.');
        if (res.ok) {
            document.getElementById('presDelegateVpForm')?.reset();
            setTimeout(() => {
                { const _el = document.getElementById('presDelegateVpModal'); if (_el) _el.style.display = 'none'; }
                msg.innerText = '';
            }, 800);
        }
    });

    // Trigger Vice President workspace automatically whenever logged in as Vice President
    if (localStorage.getItem('mocusma_token') && localStorage.getItem('mocusma_role') === 'Vice President') {
        setTimeout(loadVicePresidentDashboard, 120);
    }
})();
