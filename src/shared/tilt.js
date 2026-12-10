/* 轻量 3D 倾斜 + 跟随高光。纯原生，无依赖；不碰 React。 */
(function (g) {
  'use strict';

  const NS = (g.IMT_TILT = g.IMT_TILT || {});
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function bind(el, limit) {
    if (el.dataset.tiltBound === '1') return;
    el.dataset.tiltBound = '1';

    if (!el.querySelector(':scope > .tilt-glow')) {
      const glow = document.createElement('span');
      glow.className = 'tilt-glow';
      glow.setAttribute('aria-hidden', 'true');
      el.appendChild(glow);
    }

    let frame = 0;
    let next = null;
    let lastPaint = 0;

    const paint = () => {
      frame = 0;
      lastPaint = performance.now();
      if (!next) return;
      el.style.setProperty('--tilt-x', next.rx + 'deg');
      el.style.setProperty('--tilt-y', next.ry + 'deg');
      el.style.setProperty('--mx', next.mx + 'px');
      el.style.setProperty('--my', next.my + 'px');
    };

    el.addEventListener('pointermove', (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const py = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
      next = {
        rx: ((0.5 - py) * 2 * limit).toFixed(2),
        ry: ((px - 0.5) * 2 * limit).toFixed(2),
        mx: (px * rect.width).toFixed(0),
        my: (py * rect.height).toFixed(0)
      };
      // 倾斜会让玻璃卡重新采样背景，限到 ~30fps，肉眼仍然顺
      if (!frame && performance.now() - lastPaint >= 32) frame = requestAnimationFrame(paint);
    });

    el.addEventListener('pointerleave', () => {
      next = null;
      el.style.setProperty('--tilt-x', '0deg');
      el.style.setProperty('--tilt-y', '0deg');
    });
  }

  NS.scan = function (root, limit) {
    if (reduced()) return 0;
    const max = Number(limit) || 2;
    const list = (root || document).querySelectorAll('[data-tilt]');
    list.forEach((el) => bind(el, max));
    return list.length;
  };
})(window);
