/* 设置页仅展示预写样例，拖动滑杆和切换语种都不调用翻译通道。 */
(function (g) {
  'use strict';
  const samples = {
    'zh-CN': ['繁星满天的夜晚', '快看星星！'],
    'zh-TW': ['繁星滿天的夜晚', '快看星星！'],
    en: ['A starry night', 'Look at the stars!'],
    ja: ['満天の星空', '星を見て！'],
    ko: ['별이 빛나는 밤', '별을 봐!'],
    fr: ['Une nuit étoilée', 'Regarde les étoiles !'],
    de: ['Eine sternenklare Nacht', 'Schau dir die Sterne an!'],
    es: ['Una noche estrellada', '¡Mira las estrellas!'],
    ru: ['Звёздная ночь', 'Смотри на звёзды!'],
    pt: ['Uma noite estrelada', 'Olhe as estrelas!'],
    it: ['Una notte stellata', 'Guarda le stelle!'],
    ar: ['ليلة مرصعة بالنجوم', 'انظر إلى النجوم!'],
    vi: ['Một đêm đầy sao', 'Nhìn những vì sao kìa!'],
    th: ['ค่ำคืนที่เต็มไปด้วยดาว', 'ดูดาวสิ!']
  };
  const $ = id => document.getElementById(id);
  const page = $('readingPreview');
  const source = $('sampleSource');
  const caption = $('captionPreview');
  const replay = $('replayPreview');

  function renderText() {
    const lang = page.dataset.lang;
    const title = samples[lang][0];
    const old = $('sampleTranslation');
    const next = old.cloneNode(false);
    next.lang = lang;
    next.classList.toggle('imt-arrive', page.classList.contains('imt-style-gradual'));
    // 与正文一致，只在适合按字拆分的短标题上做逐字动画。
    if (!replay.hidden && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(title)) {
      Array.from(title).forEach((glyph, index) => {
        const letter = document.createElement('span');
        letter.className = 'imt-arrive-letter';
        letter.style.setProperty('--imt-delay', index * 16 + 'ms');
        letter.textContent = glyph;
        next.appendChild(letter);
      });
    } else {
      next.textContent = title;
    }
    old.replaceWith(next);
  }
  replay.addEventListener('click', renderText);

  g.IMT_PREVIEW = function (settings) {
    const lang = Object.hasOwn(samples, settings.targetLang) ? settings.targetLang : 'zh-CN';
    const gradual = settings.style === 'gradual';
    if (page.dataset.lang !== lang || page.classList.contains('imt-style-gradual') !== gradual) {
      page.dataset.lang = lang;
      page.classList.toggle('imt-style-gradual', gradual);
      page.classList.toggle('imt-style-muted', !gradual);
      replay.hidden = !gradual;
      const mark = document.createElement('mark');
      mark.textContent = lang === 'en' ? '繁星' : 'starry';
      source.lang = lang === 'en' ? 'zh-CN' : 'en';
      source.replaceChildren(...(lang === 'en' ? [mark, '满天的夜晚'] : ['A ', mark, ' night']));
      $('sampleNative').lang = source.lang;
      $('sampleNative').textContent = samples[source.lang][1];
      $('sampleCaption').lang = lang;
      $('sampleCaption').textContent = samples[lang][1];
      renderText();
    }
    page.style.setProperty('--imt-scale', settings.fontScale || 1);
    const palette = g.IMT_PALETTES[settings.selectionPalette] || g.IMT_PALETTES.gold;
    const mark = source.querySelector('mark');
    mark.style.color = settings.selectionTranslate === false ? '' : palette.text;
    mark.style.backgroundColor = settings.selectionTranslate === false ? '' : palette.paper + 'CA';
    const yt = settings.youtube || {};
    caption.style.setProperty('--sample-size', yt.fontSize || 26);
    caption.style.setProperty('--imt-yt-bottom', (yt.bottom || 13) + '%');
  };
})(window);
