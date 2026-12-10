/* 把原生 <select> 换成一个风格统一的自绘下拉。
   原生 select 留在 DOM 里继续持有 value，只是隐藏；改动时手动派发 change。 */
(function (g) {
  'use strict';

  const NS = (g.IMT_SELECT = g.IMT_SELECT || {});

  const CHEV =
    '<svg class="chev" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  const TICK =
    '<svg class="tick" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';

  function enhance(select) {
    if (!select || select.dataset.enhanced === '1') return null;
    select.dataset.enhanced = '1';

    const wrap = document.createElement('div');
    wrap.className = 'cselect';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cselect-btn';
    btn.id = (select.id || 'cselect') + '-btn';
    btn.setAttribute('role', 'combobox');
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');

    const valueEl = document.createElement('span');
    valueEl.className = 'cselect-label';
    btn.appendChild(valueEl);
    btn.insertAdjacentHTML('beforeend', CHEV);

    const layer = document.createElement('div');
    layer.className = 'cselect-layer';
    layer.hidden = true;
    if (typeof layer.showPopover === 'function') layer.setAttribute('popover', 'manual');
    const panel = document.createElement('div');
    panel.className = 'cselect-panel';
    panel.id = btn.id + '-panel';
    panel.setAttribute('role', 'listbox');
    btn.setAttribute('aria-controls', panel.id);

    const items = [];
    Array.from(select.options).forEach((opt, i) => {
      const el = document.createElement('div');
      el.className = 'cselect-option';
      el.setAttribute('role', 'option');
      el.dataset.value = opt.value;
      el.id = panel.id + '-' + i;
      const text = document.createElement('span');
      text.textContent = opt.textContent;
      el.appendChild(text);
      el.insertAdjacentHTML('beforeend', TICK);
      el.addEventListener('click', () => commit(opt.value));
      el.addEventListener('pointermove', () => setActive(i, false));
      panel.appendChild(el);
      items.push(el);
    });

    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(btn);
    layer.appendChild(panel);
    document.body.appendChild(layer);
    wrap.appendChild(select);
    select.classList.add('cselect-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const lab = document.querySelector('label[for="' + select.id + '"]');
    if (lab) {
      lab.setAttribute('for', btn.id);
      if (!lab.id) lab.id = btn.id + '-label';
      panel.setAttribute('aria-labelledby', lab.id);
    }

    let open = false;
    let activeIndex = -1;
    let query = '';
    let lastTyped = 0;

    function sync() {
      const opt = select.options[select.selectedIndex];
      valueEl.textContent = opt ? opt.textContent : '';
      items.forEach((el, i) => el.setAttribute('aria-selected', String(i === select.selectedIndex)));
    }

    function setActive(i, scroll = true) {
      if (!items.length) return;
      const index = Math.max(0, Math.min(items.length - 1, i));
      if (activeIndex === index && !scroll) return;
      items[activeIndex]?.classList.remove('active');
      activeIndex = index;
      items[index].classList.add('active');
      btn.setAttribute('aria-activedescendant', items[index].id);
      if (!scroll) return;
      const el = items[activeIndex];
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (top < panel.scrollTop) panel.scrollTop = Math.max(0, top - 6);
      else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight + 6;
    }

    function commit(value) {
      if (select.value !== value) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sync();
      close(true);
    }

    function position() {
      const rect = btn.getBoundingClientRect();
      const gap = 5, edge = 6;
      const below = window.innerHeight - rect.bottom - gap - edge;
      const above = rect.top - gap - edge;
      const up = below < 168 && above > below;
      const width = Math.min(Math.max(rect.width, 156), window.innerWidth - 2 * edge);
      const left = Math.max(edge, Math.min(rect.right - width, window.innerWidth - width - edge));
      Object.assign(panel.style, {
        width: width + 'px', left: left + 'px',
        maxHeight: Math.max(0, Math.min(260, up ? above : below)) + 'px',
        top: up ? 'auto' : (rect.bottom + gap) + 'px',
        bottom: up ? (window.innerHeight - rect.top + gap) + 'px' : 'auto'
      });
    }

    function onScroll(e) {
      if (!layer.contains(e.target)) position();
    }

    function openPanel(where) {
      if (open) return;
      open = true;
      layer.hidden = false;
      if (layer.hasAttribute('popover')) layer.showPopover();
      position();
      window.addEventListener('resize', position);
      document.addEventListener('scroll', onScroll, true);
      btn.setAttribute('aria-expanded', 'true');
      setActive(where === 'last' ? items.length - 1 : select.selectedIndex);
    }

    function close(refocus) {
      if (!open) return;
      open = false;
      if (layer.hasAttribute('popover')) layer.hidePopover();
      layer.hidden = true;
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', onScroll, true);
      btn.setAttribute('aria-expanded', 'false');
      btn.removeAttribute('aria-activedescendant');
      items[activeIndex]?.classList.remove('active');
      activeIndex = -1;
      query = '';
      if (refocus) btn.focus({preventScroll:true});
    }

    // Keep focus on the combobox. Dismiss on click so the same gesture never
    // lands on the subtitle switch exposed by dismissal.
    layer.addEventListener('mousedown', e => e.preventDefault());
    layer.addEventListener('click', e => {
      if (e.target === layer) close(true);
    });

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (open) close(true);
      else openPanel();
    });

    btn.addEventListener('keydown', (e) => {
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowUp':
          e.preventDefault();
          if (!open) openPanel(e.key === 'ArrowUp' ? 'last' : 'first');
          else setActive(activeIndex + (e.key === 'ArrowDown' ? 1 : -1));
          break;
        case 'Enter':
        case ' ':
          e.preventDefault();
          if (open) commit(items[activeIndex].dataset.value);
          else openPanel();
          break;
        case 'Home':
        case 'End':
          e.preventDefault();
          if (!open) openPanel();
          setActive(e.key === 'Home' ? 0 : items.length - 1);
          break;
        case 'Escape':
          if (open) { e.preventDefault(); e.stopPropagation(); }
          close(true);
          break;
        case 'Tab':
          close(false);
          break;
        default: {
          if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key.length !== 1) break;
          const now = performance.now();
          query = (now - lastTyped < 800 ? query : '') + e.key.toLowerCase();
          lastTyped = now;
          const match = Array.from(select.options).findIndex(opt => {
            const lang = g.IMT_LANGUAGES?.find(l => l.code === opt.value);
            return [opt.textContent, opt.value, lang?.en].some(s => s?.toLowerCase().startsWith(query));
          });
          if (match >= 0) {
            e.preventDefault();
            if (!open) openPanel();
            setActive(match);
          }
          break;
        }
      }
    });

    sync();
    select._cselectSync = sync;
    return { sync, select };
  }

  NS.enhance = enhance;
  NS.syncAll = function (root) {
    (root || document).querySelectorAll('select').forEach((s) => {
      if (s._cselectSync) s._cselectSync();
    });
  };
})(window);
