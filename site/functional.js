(() => {
    const api = window.STEINWALL.apiUrl;
    const $ = s => document.querySelector(s);
    async function post(path, b) { const r = await fetch(api + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const d = await r.json(); if (!r.ok)
        throw Error(d.error || 'Unavailable'); return d; }
    $('#recover-form')?.addEventListener('submit', async (e) => { e.preventDefault(); const f = e.currentTarget, b = f.querySelector('button'), out = f.querySelector('[role=status]'); b.disabled = true; try {
        out.textContent = (await post('/license/resend', { email: f.email.value })).message;
    }
    catch {
        out.textContent = 'Key recovery is unavailable. Please try again later or email support.';
    } b.disabled = false; });
    let key = '';
    function activation() { const tool = $('#activation-tool').value; $('#activation-command').textContent = (tool === 'claude' ? '/steinwall:' : tool === 'powershell' ? 'node "$HOME/.steinwall/bin/steinwall.mjs" ' : 'node ~/.steinwall/bin/steinwall.mjs ') + 'license activate ' + key; }
    if ($('#license-status')) {
        const session = new URLSearchParams(location.search).get('session_id');
        let busy = false;
        const retry = $('#license-retry'), status = $('#license-status');
        async function load() { if (busy || !session)
            return; busy = true; retry.hidden = true; status.textContent = 'Waiting for confirmed payment and license provisioning…'; for (let i = 0; i < 10; i++) {
            try {
                const r = await fetch(api + '/license?session_id=' + encodeURIComponent(session));
                if (r.ok && r.status === 200) {
                    const d = await r.json();
                    key = d.token;
                    $('#license-key').textContent = key;
                    $('#license-ref').textContent = 'https://steinwall.dev/?ref=' + d.referralCode;
                    activation();
                    $('#license-result').hidden = false;
                    status.textContent = 'Your Pro license is ready. Keep the key private.';
                    busy = false;
                    return;
                }
                if (r.status !== 202)
                    break;
            }
            catch {
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 1500));
        } status.textContent = 'Your license is not ready yet. Payment confirmation may still be processing. Check again, recover it by email, or contact support.'; retry.hidden = false; busy = false; }
        $('#activation-tool').onchange = activation;
        retry.onclick = load;
        if (session)
            load();
        else
            status.textContent = 'Recover your purchase key below. If you have just paid, use the confirmation link from checkout.';
    }
    const form = $('#manage-form');
    if (form) {
        form.onsubmit = async (e) => { e.preventDefault(); const out = form.querySelector('[role=status]'), b = form.querySelector('button'); b.disabled = true; try {
            const d = await post('/portal', { token: form.token.value.trim() });
            const url = new URL(d.url);
            if (url.protocol !== 'https:' || !['billing.stripe.com', 'billing.stripe.test'].includes(url.hostname))
                throw Error();
            location.assign(url.href);
        }
        catch {
            out.textContent = 'Unable to open billing. Check the key or try again later.';
            b.disabled = false;
        } };
        $('#show-referral').onclick = async () => { try {
            const d = await post('/license-refresh', { token: form.token.value.trim() });
            const payload = JSON.parse(atob(d.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
            if (!payload.ref)
                throw Error();
            $('#manage-ref').textContent = 'https://steinwall.dev/?ref=' + payload.ref;
            $('#manage-referral').hidden = false;
            form.querySelector('[role=status]').textContent = 'Referral link ready.';
        }
        catch {
            form.querySelector('[role=status]').textContent = 'Check your license key or try again later.';
        } };
    }
})();
