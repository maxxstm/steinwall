// A single 45-degree plane, projected in Canvas. Digits travel down the plane,
// receding above and growing toward the viewer. No WebGL or external assets.
(() => {
    const canvas = document.querySelector('#matrix');
    if (!canvas)
        return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx)
        return;
    let ambient = null, ambientContext = null;
    // Interior perspective is rendered by depth.js; keep the hero projection local.
    const reduced = matchMedia('(prefers-reduced-motion: reduce)'), button = document.querySelector('#motion-toggle');
    let width = 0, height = 0, raf = 0, visible = true, paused = reduced.matches, last = 0, time = 0;
    const c = Math.SQRT1_2;
    const atlas = document.createElement('canvas');
    atlas.width = 320;
    atlas.height = 48;
    const a = atlas.getContext('2d');
    a.font = '24px Consolas,monospace';
    a.fillStyle = '#b2b2b2';
    a.textAlign = 'center';
    a.textBaseline = 'middle';
    for (let i = 0; i < 10; i++)
        a.fillText(String(i), i * 32 + 16, 24);
    let columns = [];
    function resize() { width = canvas.clientWidth; height = canvas.clientHeight; const dpr = Math.min(devicePixelRatio || 1, 1.5); canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); const count = width < 700 ? 72 : 126; columns = Array.from({ length: count }, (_, i) => ({ x: (i - (count - 1) / 2) * 25, speed: 24 + (i * 17 % 31), phase: i * 137 % 1700 })); draw(); }
    function draw() { ctx.fillStyle = '#050505'; ctx.fillRect(0, 0, width, height); const focal = Math.max(420, height * .9), distance = 1000, center = height * .34; for (let i = 0; i < columns.length; i++) {
        const col = columns[i];
        for (let j = 0; j < 64; j++) {
            const y = ((j * 27 + col.phase + time * col.speed) % 1730) - 1050;
            const z = -y * c;
            const scale = focal / (distance + z);
            const x = width / 2 + col.x * scale;
            const py = center + y * c * scale;
            if (py < -20 || py > height + 30 || x < -30 || x > width + 30)
                continue;
            const size = 20 * scale;
            const fade = .2 + .6 * ((j + i) % 17) / 17;
            ctx.globalAlpha = fade;
            const digit = (j * 7 + i * 3 + Math.floor(time * .5)) % 10;
            ctx.drawImage(atlas, digit * 32, 0, 32, 48, x - size * .5, py - size * .75, size, size * 1.5);
        }
    } ctx.globalAlpha = 1; if(ambientContext){ if(ambient.width!==canvas.width||ambient.height!==canvas.height){ambient.width=canvas.width;ambient.height=canvas.height;} ambientContext.drawImage(canvas,0,0); } }
    function frame(now) {
        raf = 0;
        if (!visible || paused || document.hidden) return;
        if (last && now-last < 32) { raf=requestAnimationFrame(frame); return; }
        const dt=last?Math.min((now-last)/1000,.08):0;
        last=now;time+=dt;draw();raf=requestAnimationFrame(frame);
    }
    function sync() { last = 0; if (raf)
        cancelAnimationFrame(raf); raf = 0; if (visible && !paused && !document.hidden)
        raf = requestAnimationFrame(frame);
    else
        draw(); }
    document.addEventListener('motionchange', e => { paused = e.detail.paused; sync(); });
    reduced.addEventListener('change', () => { paused = reduced.matches; sync(); });
    if (!ambient) new IntersectionObserver(entries => { visible = entries[0].isIntersecting; sync(); }).observe(canvas);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('resize', resize, { passive: true });
    resize();
    sync();
})();
