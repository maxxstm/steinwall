(() => {
    'use strict';
    const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
    const cfg = window.STEINWALL || {};
    const api = (cfg.apiUrl || '').replace(/\/$/, '');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    async function request(path, body) { const r = await fetch((path.startsWith('/admin') ? location.origin : api) + path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: path.startsWith('/admin') ? 'include' : 'omit' }); const d = await r.json(); if (!r.ok)
        throw Object.assign(new Error(d.error || 'Service unavailable'), { status: r.status }); return d; }
    const source = (() => { try {
        const host = new URL(document.referrer).hostname;
        if (!host || host === location.hostname)
            return 'direct';
        if (/(^|\.)google\./.test(host))
            return 'google';
        if (/(^|\.)bing\./.test(host))
            return 'bing';
        if (/(^|\.)(chatgpt.com|claude.ai|perplexity.ai)$/.test(host))
            return 'ai';
        if (/(^|\.)github.com$/.test(host))
            return 'github';
        return 'other';
    }
    catch {
        return 'direct';
    } })();
    function track(event, tool = 'none', method = 'none') { if (!api || location.pathname.startsWith('/admin') || /license|manage|kuendigen/.test(location.pathname))
        return; fetch(api + '/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event, page: location.pathname, source, tool, method }), keepalive: true }).catch(() => { }); }
    track(location.pathname === '/install/' ? 'install_view' : 'page_view');
    $$('[data-example], #session-play, #session-replay').forEach(button => button.addEventListener('click', () => track('demo_start')));
    const nav = $('.site-header');
    function scroll() { nav?.classList.toggle('scrolled', scrollY > 30); }
    scroll();
    addEventListener('scroll', scroll, { passive: true });
    $('.menu-toggle')?.addEventListener('click', e => { const open = e.currentTarget.getAttribute('aria-expanded') !== 'true'; e.currentTarget.setAttribute('aria-expanded', String(open)); e.currentTarget.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); $('#nav-links').classList.toggle('open', open); });
    $$('.nav-links a').forEach(a => a.addEventListener('click', () => { $('#nav-links').classList.remove('open'); $('.menu-toggle').setAttribute('aria-expanded', 'false'); }));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') {
        $('#nav-links')?.classList.remove('open');
        $('.menu-toggle')?.setAttribute('aria-expanded', 'false');
    } });
    $$('[data-copy]').forEach(b => b.addEventListener('click', async () => { const code = document.getElementById(b.dataset.copy), out = b.parentElement.querySelector('.copy-status'); try {
        out.textContent = 'Copying…';
        let copyTimeout;
        try { await Promise.race([navigator.clipboard.writeText(code.textContent), new Promise((_, reject) => { copyTimeout = setTimeout(() => reject(new Error('Clipboard unavailable')), 1800); })]); } finally { clearTimeout(copyTimeout); }
        out.textContent = 'Copied. Run it yourself when ready.';
        if(location.pathname==='/install/'){
            const tool=b.dataset.copy.startsWith('claude')?'claude':/^(codex|powershell)/.test(b.dataset.copy)?'codex-full':'none';
            const method=b.dataset.copy==='setup-prompt'?'agent':'terminal';
            track('install_method',tool,method);
            track(b.dataset.copy==='setup-prompt'?'copy_prompt':'copy_commands',tool,method);
        }
    }
    catch {
        out.textContent = 'Copy unavailable. Select the command above and copy it manually.';
        const sel = getSelection(), range = document.createRange();
        range.selectNodeContents(code);
        sel.removeAllRanges();
        sel.addRange(range);
    } }));
    $$('[data-install-tool]').forEach(a => { const tool = a.dataset.installTool; const listing = cfg.listings?.[tool === 'claude' ? 'claude' : 'codexLite']; if (listing) {
        try {
            const u = new URL(listing);
            if (u.protocol === 'https:') {
                a.href = u.href;
                a.textContent = tool === 'claude' ? 'Get SteinWall for Claude Code' : 'Get SteinWall Briefing for Codex';
                const note=a.closest('.install-entry')?.querySelector('[data-install-note]');
                if(note)note.textContent = 'Open the SteinWall listing, review permissions and install in your app.';
                a.dataset.listing = 'true';
            }
        }
        catch { }
    } a.addEventListener('click', () => {if(!a.dataset.listing){const panel=document.getElementById(a.hash.slice(1));if(panel?.tagName==='DETAILS')panel.open=true;}track(a.dataset.listing ? 'listing_open' : 'install_tool', tool==='codex'?'codex-lite':tool, a.dataset.listing ? 'listing' : 'instructions');}); });
    $$('a[href="#codex-full"]').forEach(a=>a.addEventListener('click',()=>track('install_tool','codex-full','instructions')));
    $('#budget-generator')?.addEventListener('submit', e => { e.preventDefault(); const f = e.currentTarget; const values = [f.daily.value, f.monthly.value].map(v => v.trim().toLowerCase()); if (values.some(v => v !== 'off' && (!/^\d+(\.\d{1,2})?$/.test(v) || Number(v) <= 0 || Number(v) > 1000000))) {
        $('#budget-status').textContent = 'Use a positive amount up to $1,000,000 (at most two decimals), or off.';
        return;
    } const prefix = f.tool.value === 'claude' ? '/steinwall:' : f.tool.value === 'powershell' ? 'node "$HOME/.steinwall/bin/steinwall.mjs" ' : 'node ~/.steinwall/bin/steinwall.mjs '; $('#budget-command').textContent = prefix + 'budget --daily ' + values[0] + ' --monthly ' + values[1]; $('#budget-status').textContent = 'Command ready. No settings have changed.'; });
    const counter = $('#savings-number');
    if (counter) {
        import('./savings-counter.js').then(({ mountSavingsCounter }) => {
            mountSavingsCounter(counter, { fetchTotal: async () => {
                const response = await fetch(api + '/telemetry', {
                    cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10000),
                });
                if (!response.ok) throw Error('Community savings unavailable');
                return (await response.json()).totalUsd;
            } });
        });
    }
    const output = $('#demo-output');
    if (output) {
        const scenes = [['# An unchanged error. Again.\n$ npm run build\nerror TS2307: Cannot find module \'./config\'', '\n\n[SteinWall] Repeated failure detected.\nInspect the import and file tree before another retry.', '\n\n$ rg --files src\nsrc/config/index.ts\n\nAgent: I will fix the import, then check the build.\n# A different strategy. Work continues.'], ['$ git push --force origin main\n\n# Full Codex example · approval-required rule', '\n\n[SteinWall] Action blocked: force push.\nCodex hooks cannot request approval.\nAsk the user to review and run this step manually.', '\n\nAgent: I will show the branch divergence first.\n$ git log --oneline --left-right main...origin/main\n\n# Understand the risk before changing the remote.'], ['# Full plugin example · usage window near its limit\nSteinWall: prepare a project handoff.', '\n\n. SteinWall / handoff.md\nGoal: repair the import and verify the build.\nDone: file tree inspected; wrong import identified.\nNext step: update import, run build, review diff.', '\n\n# Later session reads the handoff\nAgent: I have the working state and next step.\n\n# A clear continuation, without bypassing limits.']];
        let scene = 0, elapsed = 0, playing = false, visible = true, tick = 0, last = 0;
        const play = $('#demo-play');
        function render() { const count = elapsed < 4500 ? 1 : elapsed < 9500 ? 2 : 3; output.textContent = scenes[scene].slice(0, count).join(''); $('#demo-time').textContent = String(Math.min(15, Math.floor(elapsed / 1000))).padStart(2, '0') + ' / 15 sec · no audio'; play.textContent = playing ? 'Ⅱ Pause' : '▶ Play demo'; }
        function frame(now) { tick = 0; if (!playing || !visible || document.hidden) {
            last = 0;
            return;
        } if (last)
            elapsed += Math.min(100, now - last); last = now; if (elapsed >= 15000) {
            elapsed = 15000;
            playing = false;
        } render(); if (playing)
            tick = requestAnimationFrame(frame); }
        function start() { if (elapsed >= 15000)
            elapsed = 0; playing = true; last = 0; render(); if (!tick)
            tick = requestAnimationFrame(frame); track('demo_start', 'none', String(scene)); }
        function select(n, auto = true) { scene = n; elapsed = 0; playing = false; cancelAnimationFrame(tick); tick = 0; $$('[data-scene]').forEach((b, i) => { b.setAttribute('aria-selected', String(i === n)); b.tabIndex = i === n ? 0 : -1; }); output.setAttribute('aria-labelledby', 'scene-' + n); render(); if (auto)
            start(); }
        play.onclick = () => { if (playing) {
            playing = false;
            render();
        }
        else
            start(); };
        $('#demo-replay').onclick = () => select(scene);
        $$('[data-scene]').forEach(b => { b.onclick = () => select(Number(b.dataset.scene)); b.onkeydown = e => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            let n = e.key === 'Home' ? 0 : e.key === 'End' ? 2 : (scene + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
            select(n, false);
            $('#scene-' + n).focus();
        } }; });
        $('#see-demo').onclick = () => select(0);
        new IntersectionObserver(e => { visible = e[0].isIntersecting; if (visible && playing && !tick)
            tick = requestAnimationFrame(frame); }).observe($('#demo'));
        document.addEventListener('visibilitychange', () => { if (!document.hidden && playing && !tick)
            tick = requestAnimationFrame(frame); });
    }
    $$('[data-billing]').forEach(b => b.onclick = () => { $$('[data-billing]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); const annual = b.dataset.billing === 'yearly'; $('#pro-price').textContent = annual ? '$7.50' : '$9'; $('#pro-billing').textContent = annual ? '$90 billed annually' : '$9 billed monthly'; $('#pro-checkout').dataset.plan = b.dataset.billing; });
    let availability = null;
    async function founder() { try {
        availability = (await request('/founder')).state;
        $('#founder-state').textContent = ({ available: 'Limited to 500 memberships', almost_gone: 'Almost gone · limited to 500 memberships', reserved: 'Currently reserved. Please check again later.', sold_out: 'Sold out' })[availability] || 'Availability unavailable';
        $$('[data-plan="founder"]').forEach(b => { b.disabled = !['available', 'almost_gone'].includes(availability); if (availability === 'sold_out')
            b.textContent = 'Sold out'; });
    }
    catch {
        $('#founder-state').textContent = 'Availability unavailable. Please try later.';
    } }
    if ($('#pricing'))
        founder();
    let checkoutBusy = false;
    $$('[data-plan]').forEach(b => b.addEventListener('click', async () => { if (checkoutBusy)
        return; checkoutBusy = true; const original = b.textContent; b.disabled = true; b.textContent = 'Opening checkout…'; const out = $('#founder-dialog')?.open ? $('#dialog-status') : $('#checkout-status'); out.textContent = ''; try {
        const ref = new URLSearchParams(location.search).get('ref');
        const d = await request('/checkout', { plan: b.dataset.plan, ref });
        const url = new URL(d.url);
        if ((url.protocol !== 'https:' && !(cfg.preview && url.origin === location.origin)) || !(['checkout.stripe.com', 'checkout.stripe.test'].includes(url.hostname) || (cfg.preview && url.origin === location.origin)))
            throw Error();
        track('checkout_start', 'none', b.dataset.plan);
        location.assign(d.url);
    }
    catch (e) {
        out.textContent = e.status === 409 ? 'Founder places are currently unavailable. Choose Pro or try later.' : e.status === 503 ? 'Checkout is being prepared for launch. Please try again later.' : 'Checkout is unavailable. Please try again or email support.';
        b.disabled = false;
        b.textContent = original;
        checkoutBusy = false;
        if (e.status === 409)
            founder();
    } }));
    const dialog = $('#founder-dialog');
    if (dialog) {
        let dismissed = false;
        try {
            dismissed = sessionStorage.getItem('founder-seen') === '1';
        }
        catch { }
        let inView = false, visibleMs = 0, lastTime = performance.now();
        const close = () => { dialog.close(); dismissed = true; try {
            sessionStorage.setItem('founder-seen', '1');
        }
        catch { } };
        dialog.querySelectorAll('[data-dismiss],.modal-close').forEach(b => b.onclick = close);
        dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
        dialog.addEventListener('click', e => { if (e.target === dialog) {
            const r = dialog.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
                close();
        } });
        new IntersectionObserver(entries => { inView = entries[0].isIntersecting; }, { threshold: .15 }).observe($('#pricing'));
        const timer = setInterval(() => { const now = performance.now(), delta = Math.min(1000, now - lastTime); lastTime = now; if (dismissed) {
            clearInterval(timer);
            return;
        } if (!document.hidden && inView)
            visibleMs += delta; if (visibleMs >= 8000 && ['available', 'almost_gone'].includes(availability) && !document.activeElement?.closest('form') && !checkoutBusy) {
            dialog.showModal();
            dismissed = true;
            try {
                sessionStorage.setItem('founder-seen', '1');
            }
            catch { }
            clearInterval(timer);
        } }, 500);
    }
    $('#newsletter')?.addEventListener('submit', async (e) => { e.preventDefault(); const f = e.currentTarget, b = f.querySelector('button'), out = f.querySelector('[role=status]'); b.disabled = true; out.textContent = 'Requesting confirmation…'; try {
        const d = await request('/newsletter/subscribe', { email: f.email.value, consent: f.consent.checked, version: 'newsletter-2026-10-22' });
        out.textContent = d.message;
        f.reset();
    }
    catch {
        out.textContent = 'Subscription unavailable. Please try again later.';
    } b.disabled = false; });
    if ($('#newsletter-message')) {
        const params = new URLSearchParams(location.search);
        for (const action of ['confirm', 'unsubscribe']) {
            const token = params.get(action);
            if (!token)
                continue;
            history.replaceState(null, '', location.pathname);
            const b = $('#newsletter-' + action);
            b.hidden = false;
            $('#newsletter-message').textContent = action === 'confirm' ? 'Confirm that you want product updates, tips and occasional offers.' : 'Stop SteinWall marketing emails. No login required.';
            b.onclick = async () => { b.disabled = true; try {
                const d = await request('/newsletter/' + action, { token });
                $('#newsletter-message').textContent = d.message;
                b.hidden = true;
            }
            catch {
                $('#newsletter-message').textContent = 'This link is invalid, expired, or temporarily unavailable. Request a new confirmation from the footer.';
                b.disabled = false;
            } };
        }
    }
    if ($('#admin-days')) {
        async function load() { const status = $('#admin-status'), area = $('#admin-data'); area.replaceChildren(); try {
            const d = await request('/admin/stats?days=' + $('#admin-days').value);
            status.textContent = 'Read-only aggregate report. Missing values are shown as —.';
            const metrics = document.createElement('div');
            metrics.className = 'admin-metrics';
            for (const [k, v] of Object.entries(d.metrics)) {
                const card = document.createElement('div');
                card.className = 'card';
                const n = document.createElement('strong');
                n.textContent = v === null ? '—' : String(v);
                const label = document.createElement('span');
                label.textContent = k.replaceAll('_', ' ');
                card.append(n, label);
                metrics.append(card);
            }
            area.append(metrics);
            for (const key of ['pages', 'sources', 'actions']) {
                const h = document.createElement('h2');
                h.textContent = key;
                area.append(h);
                if (!d[key]?.length) {
                    const p = document.createElement('p');
                    p.textContent = 'No recorded data for this period.';
                    area.append(p);
                    continue;
                }
                const t = document.createElement('table');
                for (const row of d[key]) {
                    const tr = document.createElement('tr');
                    for (const value of Object.values(row)) {
                        const td = document.createElement('td');
                        td.textContent = String(value);
                        tr.append(td);
                    }
                    t.append(tr);
                }
                area.append(t);
            }
        }
        catch (e) {
            status.textContent = e.status === 403 ? 'Owner access required. Use the configured Cloudflare Access login.' : 'Statistics unavailable. Verify Access and API configuration.';
        } }
        $('#admin-days').onchange = load;
        load();
    }
    document.addEventListener('motionchange', e => { $$('.marquee-track').forEach(x => x.style.animationPlayState = e.detail.paused ? 'paused' : 'running'); });
    $$('.marquee').forEach(el => new IntersectionObserver(e => { el.querySelector('.marquee-track').style.animationPlayState = e[0].isIntersecting && !document.documentElement.classList.contains('motion-paused') ? 'running' : 'paused'; }).observe(el));
})();
