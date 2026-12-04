// 原脚本：千秋梦。经授权移植到 TauriTavern。
import { css } from '/lib.js';
import { download } from '/scripts/utils.js';
import { applyArchiveCardTheme, applyArchiveProseTheme, ARCHIVE_FRAME_THEME_STYLE, LEGACY_PROSE_STYLE, markArchiveFormatting, opaqueThemeColor, READER_PROSE, syncArchiveFrameTheme } from './archive-theme.js';
import { createTavernChatHelper, installChatSearchEntrypoints } from './tt-entry.js';
import { createPanelTheme } from './panel-theme.js';
import { freezeRenderedAppearance } from './rendered-appearance.js';
import { openReaderRegexDialog } from './reader-regex-dialog.js';
import { applyReaderRegex, captureReaderRules, excludeOverriddenReaderRules, formatReaderMarkdown, makeReaderRuleSet, normalizeReaderRules, parseReaderRegexFile, READER_REGEX_SET_PREFIX, READER_REGEX_UPLOADS_ID } from './reader-regex.js';
import { loadReadingFontFaces, parseReadingFontCss, selectReadingFontFaces } from './reading-font-css.js';
import { preparePagedScreenshot } from './screenshot-pages.js';
import { convertV1Backup, migrateV1Favorites } from './v1-migration.js';

(() => {
  const parentWin = window.parent && window.parent !== window ? window.parent : window;
  if (!parentWin || !parentWin.document) {
    console.warn('[ChatSearch] parent window not available.');
    return;
  }

  const doc = parentWin.document;
  const notifier = (window.toastr ?? parentWin.toastr) || null;
  const logger = window.log ?? parentWin.log ?? console;

  const PANEL_ID = 'th-chat-search-panel';
  const PANEL_BACKDROP_ID = 'th-chat-search-backdrop';
  const STYLE_ID = 'th-chat-search-style';
  const INPUT_ID = 'th-chat-search-input';
  const RESULT_ID = 'th-chat-search-results';
  const COUNTER_ID = 'th-chat-search-counter';
  const EMPTY_ID = 'th-chat-search-empty';
  const MODAL_ID = 'th-reading-modal';
  const EDITOR_ID = 'th-favorite-editor';
  const DB_NAME = 'th-chat-favorites';
  const DB_VERSION = 3;
  const STORE_NAME = 'favorites';
  const PAYLOAD_STORE_NAME = 'favorite_payload';
  const PREVIEW_TEXT_MAX_LEN = 500;
  const MESSAGE_FAVORITE_BUTTON_CLASS = 'th-chat-search-mes-favorite';
  const PURGE_DELETED_PAYLOAD_FLAG = 'th-chat-search-purge-deleted-payload-v1';
  const FRAME_SOURCE = 'data-th-favorite-frame';
  const FRAME_MARKER = `[${FRAME_SOURCE}]`;
  const FROZEN_APPEARANCE = '[data-th-frozen-appearance]';
  const READER_SIZE_FRAME = '[data-th-reader-size-frame]';
  const READING_FONT_STYLE_ID = 'th-chat-search-reader-font-faces';
  const READING_FONT_KEY = 'th-chat-search-reading-font-css';
  const READING_FONT_EXCLUDED = 'pre, code, kbd, samp, svg, math, style, script, .fa, .fa-solid, .fa-regular, .fa-brands';
  const originalReadingFonts = new WeakMap();
  const readingFontTasks = new WeakMap();
  const PANEL_HEIGHT_KEY = 'th-chat-search-panel-height';
  const PANEL_HEIGHT_MIN = 40;
  const PANEL_HEIGHT_DEFAULT = 100;
  const PANEL_HEIGHT_STEP = 5;
  const PREVIEW_HOST = '.TH-render, .xiaobaix-iframe-wrapper, .mes-code-preview';
  const STAGED_PREVIEW = '.mes-code-preview-placeholder, .mes-code-preview-pending';
  const frameLoads = new WeakMap();
  const favoriteBodyLoads = new WeakMap();
  const readerImageThumbnails = new WeakMap();
  const READING_SIZE_KEY = 'th-chat-search-reading-size';
  const READING_SIZE_DEFAULT = 100;
  const READING_SIZE_MIN = 80;
  const READING_SIZE_MAX = 160;
  const READING_SIZE_STEP = 10;
  const MAX_SCREENSHOT_HEIGHT_PX = 4096;

  let db = null;
  let readingFont = null;
  let archiveThemeObserver = null;
  let panelThemeObserver = null;
  let panelThemeFrame = 0;
  let refreshPanelTheme = () => {};
  let uploadedReaderRules = [];
  const readerHtmlCache = new Map();
  const readerRuleSetCache = new Map();

  function popupContent(message) {
    const content = doc.createElement('div');
    content.textContent = message;
    content.style.whiteSpace = 'pre-wrap';
    return content;
  }

  async function askText(message, defaultValue = '') {
    const context = parentWin.SillyTavern.getContext();
    const result = await context.callGenericPopup(popupContent(message), context.POPUP_TYPE.INPUT, defaultValue);
    return typeof result === 'string' ? result : null;
  }

  async function askConfirm(message) {
    const context = parentWin.SillyTavern.getContext();
    const result = await context.callGenericPopup(popupContent(message), context.POPUP_TYPE.CONFIRM);
    return result === context.POPUP_RESULT.AFFIRMATIVE;
  }

  function safeFavoriteHtml(html) {
    return parentWin.DOMPurify.sanitize(html, { FORCE_BODY: true });
  }

  function loadReadingSize() {
    try {
      const saved = Number(parentWin.localStorage.getItem(READING_SIZE_KEY));
      if (saved >= READING_SIZE_MIN && saved <= READING_SIZE_MAX && saved % READING_SIZE_STEP === 0) return saved;
    } catch {
      // Keep the default when browser preferences cannot be read.
    }
    return READING_SIZE_DEFAULT;
  }

  function getReadingFontCss() {
    if (readingFont) return readingFont.source;
    try {
      return parentWin.localStorage.getItem(READING_FONT_KEY) ?? '';
    } catch {
      return '';
    }
  }

  function setReadingFont(source) {
    const parsed = parseReadingFontCss(source, css, doc);
    if (source.trim() && !parsed.declarations.size) throw new Error('请在 body 中填写有效的字体声明。');
    readingFont = {
      source,
      declarations: parsed.declarations,
      faces: loadReadingFontFaces(parsed, css, {
        baseUrl: doc.baseURI,
        fetch: (url, options) => parentWin.fetch(url, { ...options, signal: AbortSignal.timeout(8000) }),
      })
        .catch(error => {
          logger.warn('[ChatSearch] reading font stylesheet failed:', error);
          return '';
        }),
    };
    return readingFont;
  }

  function saveReadingFontCss(source) {
    try {
      setReadingFont(source.trim());
    } catch {
      return false;
    }
    try {
      parentWin.localStorage.setItem(READING_FONT_KEY, readingFont.source);
    } catch {
      // The selected font still applies to this session.
    }
    const body = doc.querySelector(`#${MODAL_ID} .th-modal-body`);
    if (body) applyReadingFont(body);
    return true;
  }

  function updateReadingFontFaces(ownerDoc, faces) {
    let style = ownerDoc.getElementById(READING_FONT_STYLE_ID);
    if (!faces) {
      style?.remove();
      return;
    }
    if (!style) {
      style = ownerDoc.createElement('style');
      style.id = READING_FONT_STYLE_ID;
      ownerDoc.head.appendChild(style);
    }
    if (style.textContent !== faces) style.textContent = faces;
  }

  function updateReadingFontDeclarations(root, declarations) {
    const text = root.matches('.th-modal-body')
      ? root.querySelectorAll(`${READER_PROSE}, .th-modal-title, .th-modal-subtitle, .th-modal-meta`)
      : [root];
    for (const element of text) {
      if (!element.style || element.closest(READING_FONT_EXCLUDED)) continue;
      const originals = originalReadingFonts.get(element);
      if (originals) {
        for (const [property, value, priority] of originals) element.style.setProperty(property, value, priority);
        originalReadingFonts.delete(element);
      }
      if (!declarations.size) continue;
      originalReadingFonts.set(element, Array.from(declarations.keys(), property => [
        property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property),
      ]));
      for (const [property, value] of declarations) element.style.setProperty(property, value, 'important');
    }
  }

  function applyReadingFont(body) {
    let preference = readingFont;
    if (!preference) {
      try {
        preference = setReadingFont(getReadingFontCss());
      } catch {
        preference = setReadingFont('');
      }
    }
    const task = apply();
    readingFontTasks.set(body, task);

    async function apply() {
      const frames = Array.from(body.querySelectorAll(READER_SIZE_FRAME));
      const [faces] = await Promise.all([preference.faces, ...frames.map(frame => frameLoads.get(frame))]);
      if (!body.isConnected || readingFont !== preference) return;
      const roots = [body, ...frames.map(frame => frame.contentDocument?.querySelector('.mes_text')).filter(Boolean)];
      // The screenshot library embeds all registered subsets, so register only those this article uses.
      const articleFaces = selectReadingFontFaces(faces, `${roots.map(root => root.textContent).join('')}{{user}}`, css);
      for (const root of roots) {
        updateReadingFontFaces(root.ownerDocument, articleFaces);
        updateReadingFontDeclarations(root, preference.declarations);
        root.getBoundingClientRect(); // Start loading the faces actually used by the article.
      }
      await Promise.all(roots.map(root => root.ownerDocument.fonts.ready));
      if (!body.isConnected || readingFont !== preference) return;
      const scrollTop = body.scrollTop;
      for (const frame of frames.reverse()) fitFavoriteFrame(frame);
      body.scrollTop = scrollTop;
    }
  }

  function attachReadingSize(modal) {
    const content = modal.querySelector('.th-modal-content');
    const smaller = modal.querySelector('[data-th-reading-step="-1"]');
    const larger = modal.querySelector('[data-th-reading-step="1"]');
    const reset = modal.querySelector('[data-th-reading-reset]');
    const message = modal.querySelector('.th-modal-message');
    const readerSize = Number.parseFloat(parentWin.getComputedStyle(message).fontSize);
    const savedSizes = new Map();
    for (const snapshot of message.querySelectorAll(FROZEN_APPEARANCE)) {
      // Frozen snapshots retain the capture theme's pixel base. Keep relative sizes within each snapshot.
      const size = /^calc\(\s*([\d.]+)px\s*\*\s*var\(--th-reading-scale,\s*1\)\s*\)$/.exec(snapshot.style.fontSize);
      const pixels = Number(size?.[1]);
      if (readerSize > 0 && pixels > 0) savedSizes.set(snapshot, pixels);
    }

    function applySize() {
      const size = state.readingSize;
      const scale = size / 100;
      content.style.setProperty('--th-reading-scale', String(scale));
      for (const [snapshot, pixels] of savedSizes) {
        snapshot.style.setProperty('--th-reading-scale', String(scale * readerSize / pixels));
      }
      smaller.disabled = size <= READING_SIZE_MIN;
      larger.disabled = size >= READING_SIZE_MAX;
      reset.textContent = `${size}%`;
      reset.setAttribute('aria-label', `恢复默认字号，当前 ${size}%`);
      const frames = favoriteFrames(content);
      frames.forEach(applyReaderSizeToFrame);
      for (const frame of frames.toReversed()) fitFavoriteFrame(frame);
    }

    function changeSize(size) {
      state.readingSize = Math.max(READING_SIZE_MIN, Math.min(READING_SIZE_MAX, size));
      applySize();
      try {
        parentWin.localStorage.setItem(READING_SIZE_KEY, String(state.readingSize));
      } catch {
        // The reading size stays usable for the current session.
      }
    }

    smaller.addEventListener('click', () => changeSize(state.readingSize - READING_SIZE_STEP));
    larger.addEventListener('click', () => changeSize(state.readingSize + READING_SIZE_STEP));
    reset.addEventListener('click', () => changeSize(READING_SIZE_DEFAULT));
    applySize();
  }

  async function openReadingFontDialog() {
    const context = parentWin.SillyTavern.getContext();
    const content = doc.createElement('div');
    content.className = 'th-reading-font-dialog';
    const label = doc.createElement('label');
    label.textContent = '阅读字体 CSS';
    const description = doc.createElement('p');
    description.textContent = '可用 @import 加载字体，用 body 的 font-family 和 font-weight 设置阅读字体。阅读和截图使用同一字体，清空后点应用可恢复原字体。';
    const error = doc.createElement('p');
    error.className = 'th-reading-font-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    error.textContent = '字体 CSS 未应用，请检查写法或字体链接后重试。';
    content.append(label, description, error);

    await context.callGenericPopup(content, context.POPUP_TYPE.INPUT, getReadingFontCss(), {
      label,
      inputLabel: label,
      inputDescription: description,
      rows: 7,
      placeholder: 'body {\n  font-family: "你的字体", serif;\n  font-weight: 400;\n}',
      okButton: '应用',
      cancelButton: '取消',
      wider: true,
      leftAlign: true,
      allowVerticalScrolling: true,
      onOpen(popup) {
        const textarea = popup.mainInput;
        textarea.id ||= `th-reading-font-css-${popup.id}`;
        label.htmlFor = textarea.id;
        textarea.setAttribute('data-th-reading-font-css', '');
        textarea.spellcheck = false;
        textarea.addEventListener('input', () => {
          error.hidden = true;
          textarea.removeAttribute('aria-invalid');
        });
      },
      async onClosing(popup) {
        if (popup.result !== context.POPUP_RESULT.AFFIRMATIVE) return true;
        if (await saveReadingFontCss(popup.mainInput.value)) return true;
        error.hidden = false;
        popup.mainInput.setAttribute('aria-invalid', 'true');
        popup.mainInput.focus();
        return false;
      },
    });
  }

  function scopeFavoriteCss(source, scope) {
    const ast = css.parse(source, { silent: true });

    function scopedRules(rules) {
      return rules.filter(rule => {
        if (rule.type === 'media' || rule.type === 'supports') {
          rule.rules = scopedRules(rule.rules);
          return rule.rules.length > 0;
        }
        if (rule.type !== 'rule') return false;

        rule.selectors = rule.selectors.flatMap(selector => {
          // TT already prefixes rendered regex rules with the chat-only selector.
          const relative = selector.trim()
            .replace(/^\.mes_text(?:\s+|$)/, '')
            .replace(/^(?:(?:html|body|:root)(?:\s+|$))+/, '');
          if (/^[+~]/.test(relative)) return [];
          return [relative ? `${scope} ${relative}` : scope];
        });
        return rule.selectors.length > 0;
      });
    }

    ast.stylesheet.rules = scopedRules(ast.stylesheet.rules);
    return css.stringify(ast);
  }

  function favoriteMarkup(html) {
    const template = doc.createElement('template');
    template.innerHTML = html;
    recoverInlineFavoriteFrames(template.content);
    addPreviewSources(template.content);
    template.innerHTML = safeFavoriteHtml(template.innerHTML);
    return template;
  }

  function takeFavoriteStyles(template) {
    const styles = Array.from(template.content.querySelectorAll('style'));
    styles.forEach(style => style.remove());
    return styles;
  }

  function sanitizeFavoriteFrame(source) {
    if (/<iframe\b/i.test(source)) {
      const parsed = new DOMParser().parseFromString(source, 'text/html');
      recoverInlineFavoriteFrames(parsed);
      source = parsed.documentElement.outerHTML;
    }
    return parentWin.DOMPurify.sanitize(source, {
      WHOLE_DOCUMENT: true,
      FORCE_BODY: true,
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form'],
    });
  }

  function recoverInlineFavoriteFrames(root) {
    for (const frame of root.querySelectorAll('iframe')) {
      let source = frame.getAttribute('srcdoc');
      if (source == null) {
        const data = /^data:text\/html((?:;[^,]*)?),(.*)$/is.exec(frame.getAttribute('src') ?? '');
        if (!data) continue;
        try {
          const payload = decodeURIComponent(data[2]);
          source = /;base64$/i.test(data[1])
            ? new TextDecoder().decode(Uint8Array.from(atob(payload), char => char.charCodeAt(0)))
            : payload;
        } catch {
          continue;
        }
      }
      replaceFavoriteFrame(frame, source);
    }
  }

  function saveFrameSource(element, source) {
    if (!source) {
      element.remove();
      return;
    }
    element.setAttribute(FRAME_SOURCE, encodeURIComponent(sanitizeFavoriteFrame(source)));
  }

  function replaceFavoriteFrame(frame, source) {
    const placeholder = doc.createElement('div');
    frame.replaceWith(placeholder);
    saveFrameSource(placeholder, source);
  }

  function previewCode(host) {
    const pre = host.matches('.TH-render') ? Array.from(host.children).find(child => child.matches('pre')) : host.nextElementSibling;
    const source = pre?.matches('pre') ? pre.querySelector('code')?.textContent : '';
    return source && /<(?:!doctype\s+html\b|[a-z][\w:-]*(?=[\s/>]))/i.test(source) ? source : '';
  }

  function addPreviewSources(fragment) {
    for (const host of fragment.querySelectorAll(`${PREVIEW_HOST}, ${STAGED_PREVIEW}`)) {
      if (!host.matches(FRAME_MARKER) && !host.querySelector(FRAME_MARKER)) {
        const source = previewCode(host);
        if (!source) continue;
        saveFrameSource(host, source);
      }

      // These attributes belong to TT's temporary parked runtime, not the archived UI.
      if (host.matches(STAGED_PREVIEW) || host.hasAttribute('data-tt-runtime-placeholder-height')
        || (host.hasAttribute('inert') && host.getAttribute('aria-hidden') === 'true')) {
        host.hidden = false;
        host.style.removeProperty('height');
        host.style.removeProperty('visibility');
        host.removeAttribute('inert');
        host.removeAttribute('aria-hidden');
        host.removeAttribute('data-tt-runtime-placeholder-height');
        host.removeAttribute('data-tt-runtime-iframe-height');
      }
      host.querySelectorAll('.tt-runtime-placeholder').forEach(placeholder => placeholder.remove());
    }
  }

  function copyRenderedFrameControls(source, clone) {
    const controls = 'input:not([type="password"]):not([type="file"]), textarea, option';
    const liveControls = Array.from(source.querySelectorAll(controls));
    clone.querySelectorAll(controls).forEach((node, index) => {
      const live = liveControls[index];
      if (node.matches('textarea')) node.textContent = live.value;
      else if (node.matches('option')) node.toggleAttribute('selected', live.selected);
      else if (['checkbox', 'radio'].includes(live.type)) node.toggleAttribute('checked', live.checked);
      else node.setAttribute('value', live.value);
    });
  }

  function serializeRenderedFrame(frameDoc) {
    const clone = frameDoc.documentElement.cloneNode(true);
    const sheetSelector = 'style, link[rel~="stylesheet"]';
    const sheets = Array.from(frameDoc.querySelectorAll(sheetSelector));
    const copies = Array.from(clone.querySelectorAll(sheetSelector));
    freezeRenderedAppearance(frameDoc.documentElement, clone, { scaleText: false });
    copies.forEach((node, index) => {
      try {
        const sheet = sheets[index]?.sheet;
        if (sheet?.disabled) {
          node.remove();
          return;
        }
        const rules = Array.from(sheet?.cssRules ?? [], rule => rule.cssText).join('\n');
        if (!rules) return;
        const style = frameDoc.createElement('style');
        style.media = node.media;
        style.textContent = rules;
        node.replaceWith(style);
      } catch {
        // A cross-origin stylesheet may be visible but inaccessible through CSSOM.
      }
    });

    copyRenderedFrameControls(frameDoc, clone);
    return clone.outerHTML;
  }

  async function readPreviewSource(frame, fallback) {
    const frameDoc = frame.contentDocument;
    const inline = frame.getAttribute('srcdoc');
    const loadingLwb = frame.matches('.xiaobaix-iframe') && (/^加载中[.…]*$/.test(frameDoc?.body?.textContent?.trim() ?? '')
      || /<body[^>]*>\s*加载中[.…]*\s*<\/body>/i.test(inline ?? ''));
    if (loadingLwb) return fallback;
    if (frameDoc?.body?.hasChildNodes()) return serializeRenderedFrame(frameDoc);
    if (inline) return inline;

    // Only read an in-page renderer Blob. Saved bookmarks never depend on its lifetime.
    const blobUrl = frame.getAttribute('src');
    if (blobUrl?.startsWith('blob:')) {
      try {
        const response = await parentWin.fetch(blobUrl);
        if (response.ok && /^text\/html(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
          return await response.text();
        }
      } catch {
        // A renderer can revoke the Blob as it unmounts. Use the captured code block.
      }
    }
    return fallback;
  }

  function fitFavoriteFrame(frame) {
    const root = frame.contentDocument?.documentElement;
    if (!root) return;
    frame.style.height = '1px';
    frame.style.height = `${root.scrollHeight}px`;
  }

  function refitFavoriteFrameAfterToggle(frame) {
    const frames = [frame];
    let parentFrame = frame.ownerDocument.defaultView?.frameElement;
    while (parentFrame && frameLoads.has(parentFrame)) {
      frames.push(parentFrame);
      parentFrame = parentFrame.ownerDocument.defaultView?.frameElement;
    }

    const scroller = frames.at(-1).closest('.th-modal-body, .th-fav-editor-body');
    const scrollTop = scroller?.scrollTop;
    frames.forEach(fitFavoriteFrame);
    // Measuring a 1px frame can temporarily clamp the outer scroll position.
    if (scroller) scroller.scrollTop = scrollTop;
  }

  function favoriteFrames(root) {
    const selector = `${FRAME_MARKER} > iframe`;
    const frames = Array.from(root.querySelectorAll(selector));
    for (const frame of frames) frames.push(...(frame.contentDocument?.querySelectorAll(selector) ?? []));
    return frames;
  }

  function watchArchiveTheme(message, favorite) {
    archiveThemeObserver?.disconnect();
    const frames = favoriteFrames(message);
    frames.forEach(applyReaderSizeToFrame);

    const isUser = favorite.role === 'user';
    const isSystem = favorite.role === 'system';
    const selector = `#chat .mes[is_user="${isUser}"][is_system="${isSystem}"] .mes_text`;
    const update = () => {
      const liveMessage = doc.querySelector(selector);
      const chatStyle = liveMessage ? parentWin.getComputedStyle(liveMessage) : null;
      message.style.setProperty('--th-archive-foreground', chatStyle?.color ?? '');
      if (!frames.length) return;
      const hostStyle = parentWin.getComputedStyle(doc.body);
      const scroller = message.closest('.th-modal-body');
      const scrollTop = scroller.scrollTop;
      const readerSize = parentWin.getComputedStyle(message).getPropertyValue('--th-reader-base-size').trim();
      for (const frame of frames) syncArchiveFrameTheme(frame, hostStyle, chatStyle, readerSize);
      for (const frame of frames.toReversed()) fitFavoriteFrame(frame);
      scroller.scrollTop = scrollTop;
    };
    update();
    archiveThemeObserver = new parentWin.MutationObserver(update);
    const options = { attributes: true, attributeFilter: ['class', 'style'] };
    archiveThemeObserver.observe(doc.documentElement, options);
    archiveThemeObserver.observe(doc.body, options);
    const customStyle = doc.getElementById('custom-style');
    if (customStyle) archiveThemeObserver.observe(customStyle, { childList: true, characterData: true, subtree: true });

    applyArchiveCardTheme(message);
    for (const frame of frames) {
      const root = frame.contentDocument?.documentElement;
      if (root) applyArchiveCardTheme(root, true);
    }
  }

  function applyReaderSizeToFrame(frame) {
    frame.contentDocument?.documentElement?.style.setProperty('--th-reading-scale', String(state.readingSize / 100));
  }

  function mountFavoriteFrame(container, legacyReader = false) {
    let source;
    try {
      source = decodeURIComponent(container.getAttribute(FRAME_SOURCE));
    } catch {
      return;
    }
    const frame = container.ownerDocument.createElement('iframe');
    frame.title = '收藏的前端预览';
    frame.setAttribute('sandbox', 'allow-same-origin');
    if (legacyReader) frame.setAttribute('data-th-reader-size-frame', '');
    frame.style.cssText = 'display:block;width:100%;border:0;height:1px;';
    const parsed = new Promise(resolve => {
      const deadline = Date.now() + 5000;
      function checkDocument() {
        const frameDoc = frame.contentDocument;
        if (frameDoc?.URL === 'about:srcdoc' && frameDoc.body && frameDoc.readyState !== 'loading') {
          resolve(frameDoc);
        } else if (!frame.isConnected || Date.now() >= deadline) {
          resolve(null);
        } else {
          setTimeout(checkDocument, 32);
        }
      }
      setTimeout(checkDocument, 0);
    });
    frameLoads.set(frame, parsed.then(async frameDoc => {
      if (!frameDoc) return;
      if (legacyReader) applyReaderSizeToFrame(frame);
      const baseStyle = frameDoc.createElement('style');
      baseStyle.setAttribute('data-th-archive-theme', '');
      baseStyle.textContent = ARCHIVE_FRAME_THEME_STYLE;
      frameDoc.head.prepend(baseStyle);
      syncArchiveFrameTheme(frame, parentWin.getComputedStyle(doc.body));
      fitFavoriteFrame(frame);
      frameDoc.addEventListener('toggle', () => refitFavoriteFrameAfterToggle(frame), true);
      if (frameDoc.readyState !== 'complete') {
        frame.addEventListener('load', () => refitFavoriteFrameAfterToggle(frame), { once: true });
      }
      const nested = Array.from(frameDoc.body.querySelectorAll(FRAME_MARKER), marker => mountFavoriteFrame(marker));
      if (nested.length) {
        await Promise.all(nested.filter(Boolean).map(child => frameLoads.get(child)));
        refitFavoriteFrameAfterToggle(frame);
      }
    }));
    frame.srcdoc = '<!doctype html>' + sanitizeFavoriteFrame(source);
    container.replaceChildren(frame);
    return frame;
  }

  function mountLegacyStyles(target, template, styles, favorite) {
    const computed = parentWin.getComputedStyle(target);
    const style = doc.createElement('div').style;
    style.margin = '0';
    style.overflowX = 'hidden';
    style.overflowWrap = 'anywhere';
    // TT's dialogue markup already contains the literal quotation marks.
    style.quotes = 'none';
    const lineHeight = parseFloat(computed.lineHeight) / parseFloat(computed.fontSize);
    if (Number.isFinite(lineHeight)) style.lineHeight = String(lineHeight);

    const marker = doc.createElement('div');
    const messageId = Number.isInteger(favorite.messageId) ? favorite.messageId : '';
    const html = `<html><head><style>${LEGACY_PROSE_STYLE}</style>${styles.map(node => node.outerHTML).join('')}</head><body style="${escapeHtml(style.cssText)}"><div id="chat"><div class="mes" mesid="${messageId}" is_user="${favorite.role === 'user'}" is_system="${favorite.role === 'system'}"><div class="mes_block"><div class="mes_text">${template.innerHTML}</div></div></div></div></body></html>`;
    saveFrameSource(marker, html);
    target.replaceChildren(marker);
    mountFavoriteFrame(marker, true);
  }

  function renderFavoriteMarkup(target, html, scope, favorite = null) {
    const template = favoriteMarkup(html);
    const styles = takeFavoriteStyles(template);
    const frozen = template.content.querySelector(FROZEN_APPEARANCE);
    if (favorite && styles.length && !frozen) {
      mountLegacyStyles(target, template, styles, favorite);
      return '';
    }
    for (const original of styles) {
      if (frozen && !original.hasAttribute('data-th-frozen-pseudos')) continue;
      try {
        const scoped = doc.createElement('style');
        scoped.media = original.media;
        scoped.textContent = scopeFavoriteCss(original.textContent, scope);
        if (scoped.textContent) target.before(scoped);
      } catch (error) {
        logger.warn('[ChatSearch] favorite stylesheet skipped:', error);
      }
    }
    target.replaceChildren(template.content);
    target.querySelectorAll(FRAME_MARKER).forEach(marker => mountFavoriteFrame(marker));
    return styles.map(style => style.outerHTML).join('');
  }

  const FAVORITE_PAYLOAD_FIELDS = [
    'message',
    'messageHtml',
    'images',
    'editedMessage',
    'editedMessageHtml',
    'editedAt',
    'originalMessageHtml',
    'originalMessage',
  ];

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function hasAnyPayloadFields(fav) {
    return FAVORITE_PAYLOAD_FIELDS.some(key => hasOwn(fav, key));
  }

  function splitFavoriteForStorage(fav) {
    const uuid = fav?.uuid || generateUuid();
    const meta = { ...(fav ?? {}), uuid };
    const payload = { uuid };

    let includesImages = false;
    let hasPayload = false;

    for (const key of FAVORITE_PAYLOAD_FIELDS) {
      if (!hasOwn(meta, key)) continue;
      payload[key] = meta[key];
      delete meta[key];
      hasPayload = true;
      if (key === 'images') includesImages = true;
    }

    if (hasOwn(meta, '__payloadLoaded')) delete meta.__payloadLoaded;

    const rawPreview = typeof meta.previewText === 'string' ? meta.previewText.trim() : '';
    if (rawPreview) {
      meta.previewText = rawPreview.slice(0, PREVIEW_TEXT_MAX_LEN);
    } else {
      const html =
        typeof payload.editedMessageHtml === 'string'
          ? payload.editedMessageHtml
          : typeof payload.messageHtml === 'string'
            ? payload.messageHtml
            : '';
      const text =
        typeof payload.editedMessage === 'string'
          ? payload.editedMessage
          : typeof payload.message === 'string'
            ? payload.message
            : '';
      const previewSource = html || text;
      const previewText = previewSource ? collapseWhitespace(stripTags(previewSource)) : '';
      if (previewText) {
        meta.previewText = previewText.slice(0, PREVIEW_TEXT_MAX_LEN);
      }
    }

    if (includesImages) {
      meta.hasImages = Array.isArray(payload.images) && payload.images.length > 0;
      meta.coverThumbnail = meta.hasImages ? payload.images?.[0]?.thumbnail ?? null : null;
    } else {
      meta.hasImages = Boolean(meta.hasImages);
      meta.coverThumbnail = meta.coverThumbnail ?? null;
    }

    return { meta, payload, hasPayload };
  }

  async function initDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        db = request.result;
        resolve(db);
      };

      request.onupgradeneeded = event => {
        const db = event.target.result;
        const tx = event.target.transaction;
        /** @type {IDBObjectStore} */
        let store;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          store = db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
        } else {
          store = tx.objectStore(STORE_NAME);
        }

        const ensureIndex = (name, keyPath, options) => {
          if (!store.indexNames.contains(name)) {
            store.createIndex(name, keyPath, options);
          }
        };

        ensureIndex('chatId', 'chatId', { unique: false });
        ensureIndex('charName', 'charName', { unique: false });
        ensureIndex('createdAt', 'createdAt', { unique: false });
        ensureIndex('uuid', 'uuid', { unique: true });
        ensureIndex('chatId_messageId', ['chatId', 'messageId'], { unique: false });

        if (!db.objectStoreNames.contains(PAYLOAD_STORE_NAME)) {
          db.createObjectStore(PAYLOAD_STORE_NAME, { keyPath: 'uuid' });
        }

        if (event.oldVersion < 3) {
          const payloadStore = tx.objectStore(PAYLOAD_STORE_NAME);
          const cursorReq = store.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            const record = cursor.value ?? {};

            if (record.id == null) record.id = cursor.primaryKey;

            const uuid = record.uuid || generateUuid();
            record.uuid = uuid;

            const payload = { uuid };
            let hasPayload = false;
            for (const key of FAVORITE_PAYLOAD_FIELDS) {
              if (!hasOwn(record, key)) continue;
              payload[key] = record[key];
              delete record[key];
              hasPayload = true;
            }

            record.hasImages = Array.isArray(payload.images) && payload.images.length > 0;
            record.coverThumbnail = record.hasImages ? payload.images?.[0]?.thumbnail ?? null : null;

            const rawPreview = typeof record.previewText === 'string' ? record.previewText.trim() : '';
            if (rawPreview) {
              record.previewText = rawPreview.slice(0, PREVIEW_TEXT_MAX_LEN);
            } else {
              const html =
                typeof payload.editedMessageHtml === 'string'
                  ? payload.editedMessageHtml
                  : typeof payload.messageHtml === 'string'
                    ? payload.messageHtml
                    : '';
              const text =
                typeof payload.editedMessage === 'string'
                  ? payload.editedMessage
                  : typeof payload.message === 'string'
                    ? payload.message
                    : '';
              const previewSource = html || text;
              const previewText = previewSource ? collapseWhitespace(stripTags(previewSource)) : '';
              if (previewText) {
                record.previewText = previewText.slice(0, PREVIEW_TEXT_MAX_LEN);
              }
            }

            if (hasPayload) {
              payloadStore.put(payload);
            }

            cursor.update(record);
            cursor.continue();
          };
        }
      };
    });
  }

  async function addFavoriteDB(fav, regexSet = null) {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, PAYLOAD_STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const payloadStore = tx.objectStore(PAYLOAD_STORE_NAME);

      const { meta, payload, hasPayload } = splitFavoriteForStorage(fav);

      const request = store.add(meta);
      if (hasPayload) payloadStore.put(payload);
      if (regexSet) rememberReaderRuleSet(payloadStore, regexSet);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('收藏写入已取消'));
    });
  }

  async function getAllFavoritesDB(options = {}) {
    const { includePayload = true } = options ?? {};
    if (!db) await initDB();

    if (!includePayload) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_NAME], 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }

    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, PAYLOAD_STORE_NAME], 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const payloadStore = tx.objectStore(PAYLOAD_STORE_NAME);

      const metaReq = store.getAll();
      const payloadReq = payloadStore.getAll();

      let metaResult = null;
      let payloadResult = null;

      const finish = () => {
        if (!metaResult || !payloadResult) return;
        const payloadMap = new Map(payloadResult.map(item => [item?.uuid, item]));
        resolve(
          metaResult.map(item => {
            const uuid = item?.uuid;
            const payload = uuid ? payloadMap.get(uuid) : null;
            return payload ? { ...item, ...payload } : { ...item };
          }),
        );
      };

      metaReq.onsuccess = () => {
        metaResult = Array.isArray(metaReq.result) ? metaReq.result : [];
        finish();
      };
      metaReq.onerror = () => reject(metaReq.error);

      payloadReq.onsuccess = () => {
        payloadResult = Array.isArray(payloadReq.result) ? payloadReq.result : [];
        finish();
      };
      payloadReq.onerror = () => reject(payloadReq.error);
    });
  }

  async function getFavoriteByUuidDB(uuid) {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readonly');
      const store = tx.objectStore(STORE_NAME);
      if (!store.indexNames.contains('uuid')) {
        resolve(null);
        return;
      }
      const index = store.index('uuid');
      const request = index.get(uuid);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  async function getFavoritePayloadByUuidDB(uuid) {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([PAYLOAD_STORE_NAME], 'readonly');
      const store = tx.objectStore(PAYLOAD_STORE_NAME);
      const request = store.get(uuid);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  function rememberReaderRuleSet(store, set) {
    const request = store.getKey(set.uuid);
    request.onsuccess = () => {
      if (!request.result) store.add(set);
    };
  }

  async function readReaderRuleSet(id) {
    if (typeof id !== 'string' || !id.startsWith(READER_REGEX_SET_PREFIX)) return [];
    if (!readerRuleSetCache.has(id)) {
      if (readerRuleSetCache.size >= 16) readerRuleSetCache.delete(readerRuleSetCache.keys().next().value);
      const pending = getFavoritePayloadByUuidDB(id).then(row => normalizeReaderRules(row?.rules ?? []));
      readerRuleSetCache.set(id, pending);
      pending.catch(() => readerRuleSetCache.delete(id));
    }
    return readerRuleSetCache.get(id);
  }

  async function importReaderRuleSets(rows) {
    if (!Array.isArray(rows) || !rows.length) return;
    const sets = await Promise.all(rows.map(async row => {
      const set = await makeReaderRuleSet(normalizeReaderRules(row.rules));
      if (!set || set.uuid !== row.uuid) throw new Error('Invalid reader regex rule set');
      return set;
    }));
    await new Promise((resolve, reject) => {
      const tx = db.transaction([PAYLOAD_STORE_NAME], 'readwrite');
      const store = tx.objectStore(PAYLOAD_STORE_NAME);
      for (const set of new Map(sets.map(set => [set.uuid, set])).values()) rememberReaderRuleSet(store, set);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    for (const set of sets) readerRuleSetCache.delete(set.uuid);
  }

  async function configureReaderRegex(fav, readingList) {
    const context = parentWin.SillyTavern.getContext();
    const captured = await readReaderRuleSet(fav.readerRegexSetId);
    let appliedChanges = false;
    const result = await openReaderRegexDialog({
      doc, context, capturedRules: captured, initialRules: uploadedReaderRules,
      parseFile: parseReaderRegexFile,
      async onApply({ capturedRules, uploadedRules }) {
        const editCaptured = JSON.stringify(capturedRules) !== JSON.stringify(captured);
        const editUploaded = JSON.stringify(uploadedRules) !== JSON.stringify(uploadedReaderRules);
        if (!editCaptured && !editUploaded) return true;

        const set = editCaptured ? await makeReaderRuleSet(capturedRules) : null;
        const ruleSetId = set?.uuid ?? null;
        await new Promise((resolve, reject) => {
          const tx = db.transaction([STORE_NAME, PAYLOAD_STORE_NAME], 'readwrite');
          const payloads = tx.objectStore(PAYLOAD_STORE_NAME);
          if (editUploaded) payloads.put({ uuid: READER_REGEX_UPLOADS_ID, rules: uploadedRules });
          if (editCaptured) {
            const favorites = tx.objectStore(STORE_NAME);
            const request = favorites.get(fav.id);
            request.onsuccess = () => {
              const record = request.result;
              if (!record || record.uuid !== fav.uuid || record.deletedAt != null
                || record.readerRegexSetId !== fav.readerRegexSetId) {
                tx.abort();
                return;
              }
              if (set) rememberReaderRuleSet(payloads, set);
              record.readerRegexSetId = ruleSetId;
              favorites.put(record);
            };
          }
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error || new Error('Could not save favorite regex'));
        });
        if (editCaptured) {
          fav.readerRegexSetId = ruleSetId;
          if (set) readerRuleSetCache.delete(ruleSetId);
          const favorite = state.favorites.find(item => item.id === fav.id);
          if (favorite) favorite.readerRegexSetId = ruleSetId;
          readerHtmlCache.delete(fav.uuid);
        }
        if (editUploaded) {
          uploadedReaderRules = uploadedRules;
          readerHtmlCache.clear();
        }
        appliedChanges = true;
        return true;
      },
    });
    if (appliedChanges && result === context.POPUP_RESULT.AFFIRMATIVE && state.modalVisible) {
      void openReadingModal(fav, readingList);
    }
  }

  async function deleteFavoritePayloadByUuidDB(uuid) {
    if (!uuid) return;
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([PAYLOAD_STORE_NAME], 'readwrite');
      const store = tx.objectStore(PAYLOAD_STORE_NAME);
      const request = store.delete(uuid);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async function purgeDeletedFavoritePayloadsDB() {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, PAYLOAD_STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const payloadStore = tx.objectStore(PAYLOAD_STORE_NAME);

      let payloadDeletes = 0;
      let metaUpdates = 0;

      const cursorReq = store.openCursor();
      cursorReq.onerror = () => reject(cursorReq.error);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;

        const record = cursor.value;
        if (record && record.deletedAt != null) {
          const uuid = record.uuid;
          if (uuid) {
            payloadStore.delete(uuid);
            payloadDeletes++;
          }

          let changed = false;
          if (record.hasImages || record.coverThumbnail != null) {
            record.hasImages = false;
            record.coverThumbnail = null;
            changed = true;
          }

          FAVORITE_PAYLOAD_FIELDS.forEach(key => {
            if (hasOwn(record, key)) {
              delete record[key];
              changed = true;
            }
          });

          if (hasOwn(record, '__payloadLoaded')) {
            delete record.__payloadLoaded;
            changed = true;
          }

          if (changed) {
            cursor.update(record);
            metaUpdates++;
          }
        }

        cursor.continue();
      };

      tx.oncomplete = () => resolve({ payloadDeletes, metaUpdates });
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function hydrateFavoritePayload(fav) {
    if (!fav || typeof fav !== 'object') return fav;
    if (fav.__payloadLoaded) return fav;

    if (hasAnyPayloadFields(fav)) {
      fav.__payloadLoaded = true;
      return fav;
    }

    const uuid = fav.uuid;
    if (!uuid) {
      fav.__payloadLoaded = true;
      return fav;
    }

    const payload = await getFavoritePayloadByUuidDB(uuid);
    if (payload && typeof payload === 'object') {
      FAVORITE_PAYLOAD_FIELDS.forEach(key => {
        if (hasOwn(payload, key)) fav[key] = payload[key];
      });
    }

    fav.__payloadLoaded = true;
    return fav;
  }

  async function getFavoritesByChatIdDB(chatId) {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readonly');
      const store = tx.objectStore(STORE_NAME);

      if (!store.indexNames.contains('chatId')) {
        const fallbackReq = store.getAll();
        fallbackReq.onsuccess = () => {
          const all = Array.isArray(fallbackReq.result) ? fallbackReq.result : [];
          resolve(all.filter(item => item?.chatId === chatId));
        };
        fallbackReq.onerror = () => reject(fallbackReq.error);
        return;
      }

      const index = store.index('chatId');
      const request = index.getAll(chatId);
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () => reject(request.error);
    });
  }

  async function deleteFavoriteDB(id) {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, PAYLOAD_STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const payloadStore = tx.objectStore(PAYLOAD_STORE_NAME);

      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const record = getReq.result;
        if (record?.uuid) {
          payloadStore.delete(record.uuid);
        }
        const delReq = store.delete(id);
        delReq.onsuccess = () => resolve();
        delReq.onerror = () => reject(delReq.error);
      };
      getReq.onerror = () => reject(getReq.error);
    });
  }

  async function updateFavoriteDB(fav) {
    if (!db) await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, PAYLOAD_STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const payloadStore = tx.objectStore(PAYLOAD_STORE_NAME);

      const { meta, payload, hasPayload } = splitFavoriteForStorage(fav);
      const request = store.put(meta);
      request.onsuccess = () => {
        if (hasPayload && hasAnyPayloadFields(fav)) payloadStore.put(payload);
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    });
  }

  function generateUuid() {
    if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    (crypto?.getRandomValues ? crypto.getRandomValues(bytes) : bytes.fill(Math.floor(Math.random() * 256)));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(b => b.toString(16).padStart(2, '0'));
    return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
  }

  async function compressImage(imgElement, maxSize = 400, quality = 0.75) {
    return new Promise((resolve, reject) => {
      const canvas = doc.createElement('canvas');
      const ctx = canvas.getContext('2d');

      const img = new Image();
      img.crossOrigin = 'anonymous';

      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height), 0.5);
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;

        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        let dataUrl = canvas.toDataURL('image/webp', quality);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }

        resolve(dataUrl);
      };

      img.onerror = () => reject(new Error('Image load failed'));
      img.src = imgElement.src;
    });
  }

  async function extractImagesData(imgs) {
    const results = [];

    for (const img of imgs) {
      try {
        const thumbnail = await compressImage(img);
        results.push({
          originalSrc: img.src,
          thumbnail: thumbnail,
          width: img.width,
          height: img.height,
        });
      } catch (error) {
        logger.warn('[ChatSearch] failed to compress image:', error);
      }
    }

    return results;
  }

  const state = {
    helper: null,
    panelRequest: 0,
    highlightedElement: null,
    highlightTimer: null,
    keydownHandler: null,
    cleanupEntrypoints: null,
    currentMode: 'search',
    favorites: [],
    messageActionsObserver: null,
    modalVisible: false,
    readingRequest: 0,
    readingSize: loadReadingSize(),
    galleryView: 'list',
    selectedCharacter: null,
    actionsPopoverOpen: false,
    jumpInProgress: false,
    screenshotInProgress: false,
    renderEpoch: 0,
  };

  let elements = null;

  function cleanupElements() {
    panelThemeObserver?.disconnect();
    if (panelThemeFrame) parentWin.cancelAnimationFrame(panelThemeFrame);
    archiveThemeObserver?.disconnect();
    archiveThemeObserver = null;
    const panel = doc.getElementById(PANEL_ID);
    if (panel) panel.remove();
    doc.getElementById(PANEL_BACKDROP_ID)?.remove();

    const modal = doc.getElementById(MODAL_ID);
    if (modal) modal.remove();

    const editor = doc.getElementById(EDITOR_ID);
    if (editor) editor.remove();

    const style = doc.getElementById(STYLE_ID);
    if (style) style.remove();
    doc.getElementById(READING_FONT_STYLE_ID)?.remove();

    if (state.keydownHandler) {
      doc.removeEventListener('keydown', state.keydownHandler, true);
      state.keydownHandler = null;
    }

    if (state.messageActionsObserver) {
      state.messageActionsObserver.disconnect();
      state.messageActionsObserver = null;
    }

    if (state.highlightTimer) {
      clearTimeout(state.highlightTimer);
      state.highlightTimer = null;
    }

    if (state.highlightedElement) {
      state.highlightedElement.classList.remove('th-chat-search-target');
      state.highlightedElement = null;
    }

    state.cleanupEntrypoints?.();
    state.cleanupEntrypoints = null;
    doc.querySelectorAll(`#chat .${MESSAGE_FAVORITE_BUTTON_CLASS}`).forEach(button => button.remove());
    doc.documentElement.style.removeProperty('--th-panel-height-scale');

    elements = null;
  }

  if (typeof parentWin.__thChatSearchCleanup === 'function') {
    try {
      parentWin.__thChatSearchCleanup();
    } catch (error) {
      logger.warn('[ChatSearch] previous cleanup failed:', error);
    }
  }
  parentWin.__thChatSearchCleanup = cleanupElements;

  function watchPanelTheme() {
    const rules = doc.getElementById(STYLE_ID).sheet.cssRules;
    refreshPanelTheme = createPanelTheme(doc, rules[0].style);
    const visible = () => state.modalVisible || elements?.panel.classList.contains("th-visible") || doc.getElementById(EDITOR_ID);
    panelThemeObserver = new parentWin.MutationObserver(() => {
      if (panelThemeFrame || !visible()) return;
      panelThemeFrame = parentWin.requestAnimationFrame(() => {
        panelThemeFrame = 0;
        if (visible()) refreshPanelTheme();
      });
    });
    const options = { attributes: true, attributeFilter: ["style", "class"] };
    panelThemeObserver.observe(doc.documentElement, options);
    panelThemeObserver.observe(doc.body, options);
    const customStyle = doc.getElementById("custom-style");
    if (customStyle) panelThemeObserver.observe(customStyle, { childList: true, characterData: true, subtree: true });
  }

  function injectStyle() {
    if (doc.getElementById(STYLE_ID)) return;

    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
:root {
  --th-panel-viewport-height: 100vh;
  /* A theme can use a nearly transparent tint with blur disabled. Keep the dialog surface opaque. */
  --th-panel-tint: var(--SmartThemeBlurTintColor, #12131b);
  --th-panel-surface: var(--th-panel-auto-surface, rgb(from var(--th-panel-tint) r g b / 1));
  --th-panel-top: max(16px, calc((var(--th-panel-viewport-height) - 760px) / 2), env(safe-area-inset-top, 0px));
  --th-panel-bottom: max(16px, env(safe-area-inset-bottom, 0px));
  --th-panel-available-height: min(760px, calc(var(--th-panel-viewport-height) - var(--th-panel-top) - var(--th-panel-bottom)));
  --th-panel-height-limit: min(var(--th-panel-available-height), max(230px, calc(var(--th-panel-available-height) * var(--th-panel-height-scale, 1))));
}

#${PANEL_BACKDROP_ID} {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 2147482999;
}
#${PANEL_BACKDROP_ID}:has(+ #${PANEL_ID}.th-visible) {
  display: block;
}

#${PANEL_ID} {
  --th-bg-color: var(--th-panel-surface, var(--th-panel-tint));
  --th-text-color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  --th-muted-color: var(--SmartThemeEmColor, rgba(255, 255, 255, 0.75));
  --th-border-color: var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.28));
  --th-accent-color: var(--SmartThemeQuoteColor, rgba(129, 140, 248, 1));
  --th-chip-color: color-mix(in srgb, var(--th-accent-color) 32%, transparent);
  --th-scrollbar-color: color-mix(in srgb, var(--th-accent-color) 35%, transparent);
  --th-input-bg: color-mix(in srgb, var(--th-bg-color) 70%, transparent);
  --th-input-bg-focus: color-mix(in srgb, var(--th-bg-color) 60%, transparent);
  --th-input-border: color-mix(in srgb, var(--th-border-color) 70%, transparent);
  --th-highlight-color: color-mix(in srgb, var(--th-accent-color) 45%, transparent);
  --th-target-border: color-mix(in srgb, var(--th-accent-color) 65%, transparent);
  --th-inline-bg: color-mix(in srgb, var(--th-accent-color) 16%, transparent);
  --th-inline-bg-hover: color-mix(in srgb, var(--th-accent-color) 28%, transparent);
  --th-result-bg: color-mix(in srgb, var(--th-bg-color) 12%, transparent);
  --th-result-border: color-mix(in srgb, var(--th-border-color) 70%, transparent);
  position: fixed;
  top: var(--th-panel-top);
  left: 50%;
  transform: translateX(-50%);
  width: min(540px, calc(100vw - 48px));
  max-height: var(--th-panel-height-limit);
  display: none;
  flex-direction: column;
  gap: 12px;
  border-radius: 14px;
  padding: 18px 20px;
  z-index: 2147483000;
  border: 1px solid color-mix(in srgb, var(--th-border-color) 100%, transparent);
  background: var(--th-panel-tint);
  background: var(--th-panel-surface, var(--th-panel-tint));
  color: var(--th-text-color);
  box-shadow: none;
  backdrop-filter: blur(var(--SmartThemeBlurStrength, 10px));
}
#${PANEL_ID}.th-visible {
  display: flex;
}
#${PANEL_ID}.th-hidden {
  display: none;
}

@supports (height: 100dvh) {
  :root {
    --th-panel-viewport-height: 100dvh;
  }
}

#${PANEL_ID} > :not(#${RESULT_ID}) {
  flex-shrink: 0;
}

#${PANEL_ID} .th-chat-search-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  align-items: center;
  gap: 12px;
  font-weight: 600;
  font-size: 16px;
}

#${PANEL_ID} .th-chat-search-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

#${PANEL_ID} .th-actions-menu {
  position: relative;
}

#${PANEL_ID} .th-actions-toggle {
  padding: 6px 10px;
  min-width: 36px;
}

#${PANEL_ID} .th-actions-toggle span {
  display: none;
}

#${PANEL_ID} .th-actions-popover {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  min-width: 200px;
  max-height: min(260px, calc(var(--th-panel-viewport-height) / 2 - 32px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 14px;
  background: var(--th-bg-color);
  background: var(--th-panel-surface, var(--th-panel-tint));
  border: 1px solid color-mix(in srgb, var(--th-border-color) 90%, transparent);
  box-shadow: none;
  backdrop-filter: blur(calc(var(--SmartThemeBlurStrength, 10px) * 1.25));
  z-index: 10;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  scrollbar-gutter: stable;

  opacity: 0;
  transform: translateY(6px) scale(0.98);
  pointer-events: none;
  visibility: hidden;
  transition: opacity 0.18s ease, transform 0.18s ease, visibility 0.18s ease;
}

#${PANEL_ID} .th-actions-popover::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.18), rgba(255, 255, 255, 0.04));
  opacity: 0.9;
  pointer-events: none;
}

#${PANEL_ID} .th-actions-popover.th-popover-open {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
  visibility: visible;
}

#${PANEL_ID} .th-actions-popover .th-inline-button {
  position: relative;
  width: 100%;
  justify-content: flex-start;
  padding: 8px 12px;
  gap: 10px;
  min-height: 36px;
  border-radius: 10px;
}

#${PANEL_ID} .th-panel-height-setting {
  position: relative;
  display: grid;
  flex-shrink: 0;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 4px 8px;
  padding: 2px 2px 8px;
  border-bottom: 1px solid var(--th-border-color);
  font-size: 0.9em;
}

#${PANEL_ID} .th-panel-height-setting output {
  text-align: end;
  font-variant-numeric: tabular-nums;
}

#${PANEL_ID} .th-panel-height-setting label {
  white-space: nowrap;
}

#${PANEL_ID} .th-panel-height-setting input {
  -webkit-appearance: auto;
  appearance: auto;
  width: 100%;
  min-width: 0;
  min-height: 28px;
  padding: 0;
  margin: 0;
  background: none;
  box-shadow: none;
  filter: none;
  accent-color: var(--th-accent-color);
}

#${PANEL_ID} .th-panel-height-reset {
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--th-border-color);
  border-radius: 6px;
  background: var(--th-inline-bg);
  color: inherit;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}

#${PANEL_ID} .th-panel-height-reset:hover {
  background: var(--th-inline-bg-hover);
}

#${PANEL_ID} .th-panel-height-setting :focus-visible {
  outline: 2px solid var(--th-accent-color);
  outline-offset: -1px;
}

#${PANEL_ID} .th-actions-data {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: 8px;
}

.extraMesButtons .th-chat-search-mes-favorite {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
}

.extraMesButtons .th-chat-search-mes-favorite svg {
  width: 1em;
  height: 1em;
  display: block;
  fill: currentColor;
  pointer-events: none;
}

#${PANEL_ID} .th-chat-search-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

#${PANEL_ID} .th-tab {
  background: none;
  border: none;
  color: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  border-radius: 8px;
  padding: 6px 12px;
  opacity: 0.5;
  transition: opacity 0.18s ease, background 0.18s ease;
}
#${PANEL_ID} .th-tab:hover {
  opacity: 0.75;
  background: color-mix(in srgb, var(--th-text-color) 8%, transparent);
}
#${PANEL_ID} .th-tab.th-tab-active {
  opacity: 1;
  background: var(--th-inline-bg);
}

#${PANEL_ID} .th-chat-search-close {
  background: none;
  border: none;
  color: inherit;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  border-radius: 999px;
  padding: 4px 8px;
  transition: background 0.18s ease, color 0.18s ease;
}
#${PANEL_ID} .th-chat-search-close:hover {
  background: color-mix(in srgb, var(--th-text-color) 12%, transparent);
}

#${PANEL_ID} .th-chat-search-controls {
  display: flex;
  gap: 8px;
  align-items: center;
}

#${PANEL_ID} .th-chat-search-controls input {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  background: var(--th-input-bg);
  border: 1px solid var(--th-input-border);
  border-radius: 8px;
  padding: 8px 10px;
  color: inherit;
  font-size: 14px;
  outline: none;
  transition: border 0.18s ease, background 0.18s ease;
}
#${PANEL_ID} .th-chat-search-controls input:focus {
  border-color: color-mix(in srgb, var(--th-accent-color) 70%, transparent);
  background: var(--th-input-bg-focus);
}

#${PANEL_ID} .th-inline-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  font-size: 0.93em;
  min-height: 32px;
  border-radius: 8px;
  background: var(--th-inline-bg);
  border: 1px solid color-mix(in srgb, var(--th-accent-color) 40%, transparent);
  color: inherit;
  transition: background 0.18s ease, border 0.18s ease, transform 0.18s ease;
}
#${PANEL_ID} .th-inline-button:hover {
  background: var(--th-inline-bg-hover);
  transform: translateY(-1px);
}
#${PANEL_ID} .th-inline-button:active {
  transform: translateY(0);
}
#${PANEL_ID} .th-inline-button i {
  font-size: 0.93em;
}

#${COUNTER_ID} {
  font-size: 0.93em;
  opacity: 0.8;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

#${RESULT_ID} {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding-right: 4px;
  scrollbar-gutter: stable;
}
#${RESULT_ID}::-webkit-scrollbar {
  width: 3px;
}
#${RESULT_ID}::-webkit-scrollbar-track {
  background: transparent;
}
#${RESULT_ID}::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--th-scrollbar-color) 50%, transparent);
  border-radius: 4px;
}
#${RESULT_ID}::-webkit-scrollbar-thumb:hover {
  background: var(--th-scrollbar-color);
}

#${PANEL_ID} .th-chat-search-result {
  border: 1px solid var(--th-result-border);
  border-radius: 10px;
  padding: 10px;
  background: var(--th-result-bg);
  transition: border 0.18s ease, background 0.18s ease, box-shadow 0.18s ease;
  cursor: pointer;
}
#${PANEL_ID} .th-chat-search-result:hover {
  border-color: var(--th-accent-color);
  background: color-mix(in srgb, var(--th-accent-color) 8%, transparent);
}
#${PANEL_ID} .th-chat-search-result-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
#${PANEL_ID} .th-chat-search-result-title {
  font-weight: 600;
}
#${PANEL_ID} .th-edit-icon {
  font-size: 0.93em;
  cursor: pointer;
  opacity: 0.5;
  transition: opacity 0.18s ease;
  margin-left: 4px;
}
#${PANEL_ID} .th-edit-icon:hover {
  opacity: 1;
}

#${PANEL_ID} .th-badge {
  font-size: 0.79em;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--th-chip-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

#${PANEL_ID} .th-chat-search-result-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
#${PANEL_ID} .th-chat-search-result-actions .menu_button {
  flex: 1 1 0;
}

#${PANEL_ID} .th-favorite-search-group {
  display: grid;
  gap: 8px;
}
#${PANEL_ID} .th-favorite-search-group h3 {
  margin: 0;
  font-size: 1em;
  font-weight: 600;
  overflow-wrap: anywhere;
}

#${EMPTY_ID} {
  font-size: 0.93em;
  opacity: 0.72;
  text-align: center;
  padding: 12px 0;
}

#${PANEL_ID} mark {
  background: var(--th-highlight-color);
  color: inherit;
  border-radius: 3px;
  padding: 0 2px;
}

.th-chat-search-target {
  animation: th-chat-search-pulse 1.6s ease-in-out 2;
  box-shadow: 0 0 0 2px var(--th-target-border) inset,
    0 0 20px color-mix(in srgb, var(--th-accent-color) 40%, transparent);
  border-radius: 14px !important;
}

@keyframes th-chat-search-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--th-accent-color) 85%, transparent); }
  50% { box-shadow: 0 0 0 8px color-mix(in srgb, var(--th-accent-color) 0%, transparent); }
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--th-accent-color) 85%, transparent); }
}

@media (max-width: 900px) {
  #${PANEL_ID} {
    width: min(500px, calc(100vw - 32px));
  }
}

@media (max-width: 680px) {
  :root {
    --th-panel-top: calc(clamp(12px, 9vh, 64px) + env(safe-area-inset-top, 0px));
    --th-panel-bottom: max(12px, env(safe-area-inset-bottom, 0px));
  }
  #${PANEL_ID} {
    width: calc(100vw - 24px);
    padding: 16px;
    border-radius: 12px;
  }
  #${PANEL_ID} .th-chat-search-result-actions {
    flex-wrap: nowrap;
  }
  #${PANEL_ID} .th-chat-search-result-actions .menu_button {
    flex: 1 1 0;
  }
}

@media (max-width: 480px) {
  #${PANEL_ID} {
    width: calc(100vw - 16px);
    padding: 14px;
  }
  #${PANEL_ID} .th-chat-search-result-actions {
    flex-wrap: nowrap;
  }
  #${PANEL_ID} .th-chat-search-result-actions .menu_button {
    flex: 1 1 0;
  }
}

.th-fav-subtitle {
  font-size: 0.93em;
  line-height: 1.5;
  color: var(--th-muted-color);
  margin-top: 6px;
  margin-bottom: 8px;
  font-style: italic;
  opacity: 0.85;
}

#${MODAL_ID} {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: var(--th-panel-viewport-height);
  padding-top: var(--th-panel-top);
  z-index: 2147483647;
  display: none;
  align-items: flex-start;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.3s ease;
}

#${MODAL_ID}.th-modal-visible {
  display: flex;
  opacity: 1;
}

.th-modal-backdrop {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: color-mix(in srgb, var(--SmartThemeBlurTintColor, rgba(0, 0, 0, 0.88)) 92%, transparent);
}

.th-modal-content {
  --th-reader-base-size: 16px;
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(680px, calc(100vw - 48px));
  max-height: var(--th-panel-height-limit);
  transform-origin: top center;
  background: var(--th-panel-tint);
  background: var(--th-panel-surface, var(--th-panel-tint));
  border: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.25)) 80%, transparent);
  border-radius: 20px;
  padding: 0;
  overflow: hidden;
  box-shadow: none;
  backdrop-filter: blur(var(--SmartThemeBlurStrength, 12px));
  animation: th-modal-fadein 0.3s ease;
}

@keyframes th-modal-fadein {
  from {
    opacity: 0;
    transform: scale(0.98);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.th-screenshot-progress {
  position: fixed;
  z-index: 2147483647;
  inset-inline-start: 50%;
  inset-block-end: max(16px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  padding: 6px 12px;
  border: 1px solid var(--SmartThemeBorderColor, #555);
  border-radius: 18px;
  background: var(--th-panel-surface, var(--th-panel-tint, #272727));
  color: var(--SmartThemeBodyColor, #fff);
  font-size: 13px;
  pointer-events: none;
}

.th-modal-toolbar {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 10px;
  padding: 8px 12px 0;
}

.th-modal-font-controls,
.th-modal-size-controls,
.th-modal-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.th-modal-toolbar-actions {
  margin-inline-start: auto;
}

.th-modal-font-label {
  color: var(--SmartThemeEmColor, var(--SmartThemeBodyColor, #f5f6ff));
  font-size: 12px;
  white-space: nowrap;
}

.th-modal-toolbar button {
  appearance: none;
  display: grid;
  place-items: center;
  min-width: 40px;
  min-height: 44px;
  padding: 0 4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  font: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
}

.th-modal-toolbar button:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 10%, transparent);
}

.th-modal-toolbar button:focus-visible {
  outline: 2px solid var(--SmartThemeQuoteColor, currentColor);
  outline-offset: -2px;
}

.th-modal-toolbar button:disabled {
  opacity: 0.4;
  cursor: default;
}

.th-modal-toolbar [data-th-reading-step] {
  font-size: 20px;
}

.th-modal-toolbar [data-th-reading-reset] {
  min-width: 52px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.th-modal-toolbar [data-th-reading-font],
.th-modal-toolbar [data-th-reading-regex] {
  font-size: 13px;
}

.th-reading-font-dialog label {
  font-weight: 600;
}

.th-reading-font-dialog p {
  margin: 8px 0 0;
  font-size: 0.9em;
  overflow-wrap: anywhere;
}

.th-reading-font-error {
  color: var(--SmartThemeQuoteColor, currentColor);
}

textarea[data-th-reading-font-css] {
  min-width: 0;
  width: 100%;
  max-width: 100%;
  resize: vertical;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 14px;
  line-height: 1.45;
}

.th-modal-toolbar .th-modal-close {
  font-size: 24px;
}

.th-modal-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 48px;
  height: 48px;
  background: transparent;
  border: 0;
  border-radius: 50%;
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.55;
  transition: opacity 0.15s ease, background 0.15s ease;
  touch-action: manipulation;
  z-index: 10;
}

@media (hover: hover) and (pointer: fine) {
  .th-modal-nav:hover:not(:disabled) {
    opacity: 1;
    background: color-mix(in srgb, currentColor 10%, transparent);
  }
}

.th-modal-nav:active:not(:disabled),
.th-modal-nav:focus-visible {
  opacity: 1;
  background: color-mix(in srgb, currentColor 14%, transparent);
}

.th-modal-nav:focus-visible {
  outline: 2px solid var(--SmartThemeQuoteColor, currentColor);
  outline-offset: -3px;
}

.th-modal-nav:disabled {
  opacity: 0;
  pointer-events: none;
}

.th-modal-nav-prev {
  left: 20px;
}

.th-modal-nav-next {
  right: 20px;
}

.th-modal-nav i {
  font-size: 13px;
}

.th-modal-body {
  min-height: 0;
  padding: 24px 64px 56px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior-x: contain;
  text-align: center;
  /* Hide scrollbar while keeping content scrollable */
  -ms-overflow-style: none; /* IE, Edge */
  scrollbar-width: none;    /* Firefox */
}

.th-modal-body::-webkit-scrollbar {
  width: 0;
  height: 0;
}
.th-modal-body::-webkit-scrollbar-track {
  background: transparent;
}
.th-modal-body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--SmartThemeQuoteColor, rgba(129, 140, 248, 1)) 15%, transparent);
  border-radius: 4px;
}
.th-modal-body::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--SmartThemeQuoteColor, rgba(129, 140, 248, 1)) 30%, transparent);
}

.th-modal-title {
  font-size: 1.86em;
  font-weight: 400;
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  margin: 0 auto 12px;
  line-height: 1.4;
  letter-spacing: 0.15em;
  position: relative;
  display: block;
  text-transform: uppercase;
  padding-bottom: 16px;
  max-width: 85%;
}

.th-modal-title::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 60%;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.3)) 60%, transparent) 20%,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.5)) 80%, transparent) 50%,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.3)) 60%, transparent) 80%,
    transparent
  );
}

.th-modal-subtitle {
  font-size: calc(1.14em * var(--th-reading-scale, 1));
  line-height: 1.75;
  color: var(--SmartThemeEmColor, rgba(255, 255, 255, 0.7));
  margin: 28px auto 44px;
  opacity: 0.85;
  max-width: 85%;
  position: relative;
  padding: 16px 32px;
  font-style: italic;
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.08)) 30%, transparent) 20%,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.08)) 30%, transparent) 80%,
    transparent
  );
}

.th-modal-subtitle::before {
  content: '—';
  position: absolute;
  left: 8px;
  opacity: 0.4;
}

.th-modal-subtitle::after {
  content: '—';
  position: absolute;
  right: 8px;
  opacity: 0.4;
}

.th-modal-message {
  font-size: calc(var(--th-reader-base-size) * var(--th-reading-scale, 1));
  line-height: 1.9;
  color: var(--th-archive-foreground, var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff)));
  margin: 0 auto 40px;
  text-align: left;
  max-width: 90%;
  overflow-wrap: anywhere;
  opacity: 0.92;
  quotes: none;
}

.th-modal-message * {
  quotes: none;
}

.th-modal-message pre {
  max-inline-size: 100%;
  overflow-x: auto;
}

.th-modal-message .mes-code-preview-toggle,
#${EDITOR_ID} .th-fav-editor-rich .mes-code-preview-toggle {
  display: none;
}

.th-modal-message q::before,
.th-modal-message q::after {
  content: '' !important;
}

.th-modal-message .mes_img_container {
  pointer-events: none;
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 24px;
  width: 100%;
}

.th-modal-message .mes_img_container img {
  max-width: 100%;
  height: auto;
  border-radius: 12px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
}

.th-modal-message .mes_img_container * {
  pointer-events: none;
}

.th-modal-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 36px;
  margin-top: 36px;
  position: relative;
  font-size: 0.86em;
  color: var(--SmartThemeEmColor, rgba(255, 255, 255, 0.5));
  gap: 10px;
}

.th-modal-meta::before {
  content: '';
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 40%;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.2)) 50%, transparent) 30%,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.3)) 60%, transparent) 50%,
    color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.2)) 50%, transparent) 70%,
    transparent
  );
}

.th-modal-source {
  font-weight: 400;
  opacity: 0.75;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  font-size: 0.79em;
  position: relative;
  padding: 0 20px;
  text-align: center;
  white-space: nowrap;
}

.th-modal-source::before,
.th-modal-source::after {
  content: '·';
  position: absolute;
  opacity: 0.3;
  font-size: 0.57em;
}

.th-modal-source::before {
  left: 0;
}

.th-modal-source::after {
  right: 0;
}

.th-modal-time {
  opacity: 0.55;
  font-variant-numeric: tabular-nums;
  font-size: 0.71em;
  letter-spacing: 0.08em;
  font-family: 'Courier New', monospace;
  text-align: center;
}

.th-fav-edited-text {
  text-align: left;
}

@media (max-width: 768px) {
  .th-modal-content {
    --th-reader-base-size: 15px;
    width: calc(100vw - 32px);
    border-radius: 16px;
  }

  .th-modal-body {
    padding: 16px 36px 44px;
  }

  .th-modal-title {
    font-size: 22px;
    letter-spacing: 0.12em;
    padding-bottom: 14px;
  }

  .th-modal-title::after {
    width: 70%;
  }

  .th-modal-subtitle {
    font-size: calc(15px * var(--th-reading-scale, 1));
    max-width: 85%;
    padding: 14px 28px;
    margin: 24px auto 40px;
  }

  .th-modal-message {
    line-height: 1.8;
    max-width: 95%;
  }

  .th-modal-nav {
    width: 42px;
    height: 42px;
  }

  .th-modal-nav-prev {
    left: 16px;
  }

  .th-modal-nav-next {
    right: 16px;
  }
}

@media (max-width: 480px) {
  .th-modal-content {
    --th-reader-base-size: 14px;
    width: calc(100vw - 24px);
    border-radius: 14px;
  }

  .th-modal-body {
    padding: 12px 22px 30px;
  }

  .th-modal-title {
    font-size: 20px;
    letter-spacing: 0.1em;
    padding-bottom: 12px;
  }

  .th-modal-title::after {
    width: 80%;
  }

  .th-modal-subtitle {
    font-size: calc(14px * var(--th-reading-scale, 1));
    margin: 20px auto 36px;
    max-width: 90%;
    padding: 12px 24px;
  }

  .th-modal-message {
    line-height: 1.75;
    margin-bottom: 32px;
    max-width: 100%;
  }

  .th-modal-meta {
    gap: 8px;
    padding-top: 32px;
    margin-top: 32px;
  }

  .th-modal-meta::before {
    width: 50%;
  }

  .th-modal-nav {
    width: 38px;
    height: 38px;
  }

  .th-modal-nav-prev {
    left: 12px;
  }

  .th-modal-nav-next {
    right: 12px;
  }

  .th-modal-nav i {
    font-size: 12px;
  }
}

/* 收藏编辑器 */
#${EDITOR_ID} {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
}

#${EDITOR_ID} .th-fav-editor-backdrop {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--SmartThemeBlurTintColor, rgba(0, 0, 0, 0.88)) 92%, transparent);
}

#${EDITOR_ID} .th-fav-editor-content {
  position: relative;
  width: min(720px, calc(100vw - 36px));
  max-height: calc(100vh - 72px);
  background: var(--th-panel-tint);
  background: var(--th-panel-surface, var(--th-panel-tint));
  border: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.25)) 80%, transparent);
  border-radius: 18px;
  overflow: hidden;
  box-shadow: none;
  backdrop-filter: blur(var(--SmartThemeBlurStrength, 12px));
  display: flex;
  flex-direction: column;
}

#${EDITOR_ID} .th-fav-editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.18)) 80%, transparent);
}

#${EDITOR_ID} .th-fav-editor-title {
  font-weight: 600;
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
}

#${EDITOR_ID} .th-fav-editor-close {
  background: none;
  border: none;
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  font-size: 24px;
  line-height: 1;
  width: 34px;
  height: 34px;
  cursor: pointer;
  opacity: 0.75;
}

#${EDITOR_ID} .th-fav-editor-close:hover {
  opacity: 1;
}

#${EDITOR_ID} .th-fav-editor-form {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

#${EDITOR_ID} .th-fav-editor-body {
  padding: 16px 18px 0;
  overflow: auto;
  flex: 1;
  min-height: 0;
}

#${EDITOR_ID} .th-fav-editor-label {
  display: block;
  margin-bottom: 12px;
}

#${EDITOR_ID} .th-fav-editor-label span {
  display: block;
  font-size: 12px;
  opacity: 0.8;
  margin-bottom: 6px;
}

#${EDITOR_ID} .th-fav-editor-input,
#${EDITOR_ID} .th-fav-editor-rich {
  width: 100%;
  background: color-mix(in srgb, var(--SmartThemeBlurTintColor, rgba(15, 16, 24, 0.55)) 86%, transparent);
  border: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.22)) 70%, transparent);
  border-radius: 12px;
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  padding: 10px 12px;
}

#${EDITOR_ID} .th-fav-editor-rich {
  min-height: 220px;
  line-height: 1.45;
  overflow: auto;
  outline: none;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, rgba(0, 0, 0, 0.18) 60%, transparent);
  quotes: none;
}

#${EDITOR_ID} .th-fav-editor-rich:focus {
  border-color: color-mix(in srgb, var(--th-accent-color) 70%, transparent);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--th-accent-color) 42%, transparent),
    0 0 0 3px color-mix(in srgb, var(--th-accent-color) 16%, transparent);
}

#${EDITOR_ID} .th-fav-editor-rich * {
  quotes: none;
}

#${EDITOR_ID} .th-fav-editor-rich q::before,
#${EDITOR_ID} .th-fav-editor-rich q::after {
  content: '' !important;
}

#${EDITOR_ID} .th-fav-editor-actions {
  display: flex;
  gap: 14px;
  flex-wrap: nowrap;
  justify-content: center;
  padding: 12px 18px calc(18px + env(safe-area-inset-bottom, 0px));
  margin-top: 0;
  border-top: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.18)) 80%, transparent);
  background: var(--th-panel-surface, var(--th-panel-tint));
  backdrop-filter: blur(var(--SmartThemeBlurStrength, 12px));
}

#${EDITOR_ID} .th-fav-editor-actions .menu_button {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 92px;
  height: 76px;
  padding: 10px 12px;
  border-radius: 16px;
  background: color-mix(in srgb, rgba(255, 255, 255, 0.10) 72%, transparent);
  border: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, rgba(129, 140, 248, 0.22)) 70%, transparent);
  color: var(--SmartThemeBodyColor, var(--text-color-high, #f5f6ff));
  transition: transform 0.12s ease, background 0.18s ease, border 0.18s ease, opacity 0.18s ease;
}

#${EDITOR_ID} .th-fav-editor-actions .menu_button:hover {
  background: color-mix(in srgb, rgba(255, 255, 255, 0.16) 70%, transparent);
  border-color: color-mix(in srgb, var(--th-accent-color) 40%, transparent);
  transform: translateY(-1px);
}

#${EDITOR_ID} .th-fav-editor-actions .menu_button:active {
  transform: translateY(0);
  opacity: 0.92;
}

#${EDITOR_ID} .th-fav-editor-actions .menu_button i {
  font-size: 18px;
  opacity: 0.85;
}

#${EDITOR_ID} .th-fav-editor-actions .menu_button span {
  font-size: 13px;
  letter-spacing: 0.02em;
  opacity: 0.9;
}

@media (max-width: 480px) {
  #${EDITOR_ID} {
    align-items: flex-start;
    padding: 12px 12px calc(12px + env(safe-area-inset-bottom, 0px));
  }

  #${EDITOR_ID} .th-fav-editor-content {
    width: calc(100vw - 24px);
    height: calc(100dvh - 24px - env(safe-area-inset-bottom, 0px));
    max-height: calc(100dvh - 24px - env(safe-area-inset-bottom, 0px));
    border-radius: 16px;
  }

  #${EDITOR_ID} .th-fav-editor-body {
    padding: 14px 14px 0;
  }

  #${EDITOR_ID} .th-fav-editor-actions {
    padding: 12px 14px calc(22px + env(safe-area-inset-bottom, 0px));
    gap: 12px;
  }

  #${EDITOR_ID} .th-fav-editor-actions .menu_button {
    min-width: 86px;
    height: 72px;
    border-radius: 14px;
  }
}

/* 仅展示图片：隐藏图片控制按钮/悬停浮层 */
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container button,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .menu_button,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .right_menu_button,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_controls,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_swipes,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_swipe_counter,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_enlarge,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_caption,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_delete,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_swipe_left,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_img_swipe_right,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .img_controls,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .img_control,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container .mes_buttons,
.th-modal-message .mes_img_container button,
.th-modal-message .mes_img_container .menu_button,
.th-modal-message .mes_img_container .right_menu_button,
.th-modal-message .mes_img_container .mes_img_controls,
.th-modal-message .mes_img_container .mes_img_swipes,
.th-modal-message .mes_img_container .mes_img_swipe_counter,
.th-modal-message .mes_img_container .mes_img_enlarge,
.th-modal-message .mes_img_container .mes_img_caption,
.th-modal-message .mes_img_container .mes_img_delete,
.th-modal-message .mes_img_container .mes_img_swipe_left,
.th-modal-message .mes_img_container .mes_img_swipe_right,
.th-modal-message .mes_img_container .img_controls,
.th-modal-message .mes_img_container .img_control,
.th-modal-message .mes_img_container .mes_buttons {
  display: none !important;
  visibility: hidden !important;
  opacity: 0 !important;
}

#${EDITOR_ID} .th-fav-editor-rich .mes_img_container img,
#${EDITOR_ID} .th-fav-editor-rich .mes_img_container a,
.th-modal-message .mes_img_container img,
.th-modal-message .mes_img_container a {
  pointer-events: none !important;
}

#${EDITOR_ID} .th-fav-editor-rich .mes_img_container,
.th-modal-message .mes_img_container {
  pointer-events: none !important;
}

#${EDITOR_ID} .th-fav-editor-rich .mes_img_container img,
.th-modal-message .mes_img_container img {
  max-width: 100%;
  height: auto;
}

.th-gallery-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0;
}

.th-character-card {
  display: grid;
  grid-template-columns: 60px 1fr 60px;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--th-border-color);
  border-radius: 10px;
  background: var(--th-result-bg);
  cursor: pointer;
  transition: border 0.18s ease, background 0.18s ease;
}

.th-character-card:hover {
  border-color: var(--th-accent-color);
  background: color-mix(in srgb, var(--th-accent-color) 12%, transparent);
}

.th-card-date {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  font-family: 'Georgia', serif;
  color: var(--th-accent-color);
  opacity: 0.85;
  letter-spacing: 0.05em;
}

.th-card-date-day {
  font-size: 1.5em;
  font-weight: 600;
}

.th-card-date-year {
  font-size: 0.85em;
  opacity: 0.7;
  margin-top: 4px;
}

.th-card-content {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
}

.th-character-card .th-card-content {
  padding-left: 18px;
  position: relative;
}

.th-character-card .th-card-content::before {
  content: '';
  position: absolute;
  left: 0;
  top: 20%;
  width: 1px;
  height: 70%;
  background: var(--th-accent-color);
  opacity: 0.5;
}

.th-card-title {
  font-size: 1.1em;
  font-weight: 600;
  color: var(--th-text-color);
  letter-spacing: 0.02em;
}

.th-card-subtitle {
  font-size: 0.9em;
  color: var(--th-muted-color);
  opacity: 0.75;
}

.th-card-cover {
  width: 60px;
  height: 60px;
  border-radius: 8px;
  border: 1px solid var(--th-border-color);
  object-fit: cover;
  background: var(--th-inline-bg);
}

.th-favorite-card-horizontal {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--th-result-border);
  border-radius: 10px;
  background: var(--th-result-bg);
  margin-bottom: 12px;
  transition: border 0.18s ease, background 0.18s ease;
  cursor: pointer;
}

.th-favorite-card-horizontal:hover {
  border-color: var(--th-accent-color);
  background: color-mix(in srgb, var(--th-accent-color) 8%, transparent);
}

.th-card-wrapper {
  display: flex;
  gap: 12px;
  align-items: stretch;
}

.th-card-wrapper .th-card-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.th-card-cover-large {
  width: 85px;
  height: 85px;
  border-radius: 8px;
  border: 1px solid var(--th-border-color);
  object-fit: cover;
  background: var(--th-inline-bg);
  flex-shrink: 0;
}

.th-gallery-actions {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.th-gallery-actions .th-inline-button {
  width: 100%;
  white-space: nowrap;
}

.th-gallery-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--th-muted-color);
  cursor: pointer;
  transition: all 0.2s ease;
  margin-bottom: 10px;
  font-size: 0.9em;
  opacity: 0.8;
}

.th-gallery-back:hover {
  background: var(--th-inline-bg);
  color: var(--th-text-color);
  border-color: color-mix(in srgb, var(--th-accent-color) 20%, transparent);
  opacity: 1;
}

@keyframes th-fade-in-up {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.th-animate-in {
  animation: th-fade-in-up 0.4s cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .th-animate-in {
    animation: none;
    opacity: 1;
  }
}
`;

    doc.head.appendChild(style);
  }

  function createIconButton(iconClass, labelText) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'menu_button menu_button_icon th-inline-button';
    button.setAttribute('aria-label', labelText);
    button.innerHTML = `<i class="fa-solid ${iconClass}"></i><span>${labelText}</span>`;
    return button;
  }

  function buildImagesContainerHtml(images) {
    if (!Array.isArray(images) || images.length === 0) return '';
    const imgs = images
      .map(img => {
        const src = img?.thumbnail || img?.originalSrc;
        if (!src) return '';
        return `<img src="${escapeHtml(src)}" style="max-width: 100%; height: auto;" />`;
      })
      .filter(Boolean)
      .join('');
    if (!imgs) return '';
    return `<div class="mes_img_container">${imgs}</div>`;
  }

  async function renderedReaderMarkup(fav) {
    const textSnapshot = fav.readerContentType === 'text';
    const uploads = uploadedReaderRules;
    const raw = fav.editedMessage ?? fav.message;
    if ((!textSnapshot && !uploads.length && !fav.readerRegexSetId) || typeof raw !== 'string' || !raw.trim()) return null;
    const context = parentWin.SillyTavern.getContext();
    const user = context.name1 ?? '';
    const char = fav.charName ?? fav.characterName;
    const key = fav.uuid;
    const cached = readerHtmlCache.get(key);
    if (cached?.raw === raw && cached.updatedAt === fav.updatedAt && cached.uploads === uploads
      && cached.user === user && cached.char === char && cached.ruleSet === fav.readerRegexSetId
      && cached.depth === fav.readerRegexDepth && cached.role === fav.role) return cached.html;

    let transformed = raw;
    try {
      const captured = await readReaderRuleSet(fav.readerRegexSetId);
      transformed = await applyReaderRegex(raw, captured, uploads, {
        role: fav.role, depth: fav.readerRegexDepth, char, user,
      });
    } catch (error) {
      logger.warn('[ChatSearch] reading regex failed:', error);
      notifier?.warning?.('阅读正则暂无法运行，已显示保存的内容。');
    }
    if (!textSnapshot && transformed === raw && (fav.messageHtml || fav.editedMessageHtml)) return null;

    const template = doc.createElement('template');
    const documentStart = /^\s*<(?:!doctype\s+html\b|html\b)/i;
    function createPreview(source) {
      const marker = doc.createElement('div');
      saveFrameSource(marker, source);
      return marker;
    }
    if (documentStart.test(transformed)) {
      template.content.append(createPreview(transformed));
    } else {
      template.innerHTML = formatReaderMarkdown(transformed);
      for (const code of template.content.querySelectorAll('pre > code')) {
        const source = code.textContent;
        if (documentStart.test(source) || (code.matches('.html,.htm,.language-html,.language-htm') && /<[a-z][\s\S]*>/i.test(source))) {
          code.parentElement.replaceWith(createPreview(source));
        }
      }
    }
    const html = safeFavoriteHtml(template.innerHTML) + buildImagesContainerHtml(fav.images);
    if (uploadedReaderRules === uploads) {
      if (readerHtmlCache.size >= 12) readerHtmlCache.delete(readerHtmlCache.keys().next().value);
      readerHtmlCache.set(key, { raw, updatedAt: fav.updatedAt, uploads, user, char, ruleSet: fav.readerRegexSetId,
        depth: fav.readerRegexDepth, role: fav.role, html });
    }
    return html;
  }

  function buildFavoriteContentHtml(fav) {
    if (fav?.messageHtml) return String(fav.messageHtml);

    if (fav?.editedMessageHtml) return String(fav.editedMessageHtml);

    if (fav?.editedMessage != null) {
      const text = String(fav.editedMessage);
      const html = escapeHtml(text).replace(/\r\n|\n|\r/g, '<br>');
      return `<div class="th-fav-edited-text">${html}</div>${buildImagesContainerHtml(fav.images)}`;
    }

    return escapeHtml(fav?.message ?? '').replace(/\r\n|\n|\r/g, '<br>');
  }

  function hasRenderedFavoriteContent(root) {
    const owner = root.ownerDocument;
    const view = owner.defaultView;
    if (!view) return false;
    function visible(element) {
      const visibility = view.getComputedStyle(element).visibility;
      if (visibility === 'hidden' || visibility === 'collapse') return false;
      for (let node = element; node && node !== root.parentElement; node = node.parentElement) {
        const style = view.getComputedStyle(node);
        if (style.display === 'none' || style.contentVisibility === 'hidden') return false;
        if (Number(style.opacity) === 0 && !node.getAnimations().some(animation => animation.playState === 'running')) return false;
      }
      return true;
    }

    const range = owner.createRange();
    const walker = owner.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text;
    while ((text = walker.nextNode())) {
      const parent = text.parentElement;
      if (!text.data.trim() || !parent || parent.closest('style, script, template')) continue;
      range.selectNodeContents(text);
      if (range.getClientRects().length && visible(parent)) return true;
    }
    const elements = [root, ...root.querySelectorAll('*')];
    if (root === owner.body) elements.push(owner.documentElement);
    for (const element of elements) {
      if (element.matches('img') && !element.complete && (element.currentSrc || element.getAttribute('src')) && visible(element)) return true;
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !visible(element)) continue;
      if (element.matches('iframe')) {
        if (element.contentDocument?.body && hasRenderedFavoriteContent(element.contentDocument.body)) return true;
        continue;
      }
      if (element.matches('img')) {
        if (element.naturalWidth) return true;
        continue;
      }
      if (element.matches('svg,video,audio')) return true;
      const style = view.getComputedStyle(element);
      if (style.backgroundImage !== 'none'
        || (element !== root && style.backgroundColor !== 'rgba(0, 0, 0, 0)')) return true;
      for (const pseudo of ['::before', '::after']) {
        const paint = view.getComputedStyle(element, pseudo);
        if (!paint.content || paint.content === 'none' || paint.content === 'normal' || paint.display === 'none') continue;
        if (!['""', "''"].includes(paint.content) || paint.backgroundImage !== 'none'
          || paint.backgroundColor !== 'rgba(0, 0, 0, 0)') return true;
      }
    }
    return false;
  }

  async function ensureVisibleFavoriteBody(message, fav) {
    const frames = Array.from(message.querySelectorAll(`${FRAME_MARKER} > iframe`));
    if (frames.length) {
      const loading = doc.createElement('p');
      loading.setAttribute('role', 'status');
      loading.textContent = '正在载入收藏预览…';
      message.prepend(loading);
      await Promise.all(frames.map(frame => frameLoads.get(frame)));
      loading.remove();
    }
    if (!message.isConnected || hasRenderedFavoriteContent(message)) return;

    const savedText = [fav.editedMessage, fav.message, fav.originalMessage, fav.previewText]
      .find(value => typeof value === 'string' && value.trim());
    const textHtml = savedText ? `<div style="white-space:pre-wrap">${escapeHtml(savedText)}</div>` : '';
    const images = buildImagesContainerHtml(fav.images);
    const note = textHtml || images ? '美化预览暂不可用，已显示收藏中保留的内容。' : '这条收藏没有可显示的正文。可点「定位」查看原消息。';
    message.innerHTML = `${textHtml}${images}<p><em>${note}</em></p>`;
  }

  function buildEditableHtmlFromFavorite(fav) {
    if (fav?.messageHtml) return String(fav.messageHtml);
    if (fav?.editedMessageHtml) return String(fav.editedMessageHtml);

    if (fav?.editedMessage != null) {
      const text = String(fav.editedMessage);
      return escapeHtml(text).replace(/\r\n|\n|\r/g, '<br>');
    }

    const fallback = String(fav?.message ?? '');
    if (!fallback) return '';
    return escapeHtml(fallback).replace(/\r\n|\n|\r/g, '<br>');
  }

  async function openFavoriteEditor(fav, readingList) {
    if (!fav) return;

    try {
      await hydrateFavoritePayload(fav);
    } catch (error) {
      logger.warn('[ChatSearch] failed to load favorite payload:', error);
    }

    const wrapper = doc.createElement('div');
    wrapper.id = EDITOR_ID;
    wrapper.className = 'th-fav-editor';

    const editRawText = fav.readerContentType === 'text';
    let currentHtml = editRawText ? '' : buildEditableHtmlFromFavorite(fav);
    if (!editRawText && !currentHtml && isFavoriteChat(fav)) {
      const renderedContent = await getRenderedMessageContent(fav.messageId);
      currentHtml = renderedContent ? String(renderedContent) : '';
    }
    currentHtml = await restoreFavoritePresentation(fav, currentHtml);
    const titleValue = String(fav.title ?? '');
    const subtitleValue = String(fav.subtitle ?? '');

    wrapper.innerHTML = `
      <div class="th-fav-editor-backdrop"></div>
      <div class="th-fav-editor-content" role="dialog" aria-modal="true">
        <div class="th-fav-editor-header">
          <div class="th-fav-editor-title">编辑收藏</div>
          <button type="button" class="th-fav-editor-close" aria-label="关闭">×</button>
        </div>
        <div class="th-fav-editor-form">
          <div class="th-fav-editor-body">
            <label class="th-fav-editor-label">
              <span>标题</span>
              <input type="text" class="th-fav-editor-input th-fav-editor-title-input" value="${escapeHtml(titleValue)}" />
            </label>
            <label class="th-fav-editor-label">
              <span>副标题（金句/台词）</span>
              <input type="text" class="th-fav-editor-input th-fav-editor-subtitle-input" value="${escapeHtml(subtitleValue)}" />
            </label>
            <label class="th-fav-editor-label">
              <span>${editRawText ? '正文原文（阅读时应用正则）' : '正文'}</span>
              ${editRawText
                ? '<textarea class="th-fav-editor-rich" spellcheck="false"></textarea>'
                : '<div class="th-fav-editor-rich" contenteditable="true" spellcheck="false"></div>'}
            </label>
          </div>
          <div class="th-fav-editor-actions">
            <button type="button" class="menu_button th-fav-editor-save"><i class="fa-solid fa-check"></i><span>保存</span></button>
            <button type="button" class="menu_button th-fav-editor-cancel"><i class="fa-solid fa-xmark"></i><span>取消</span></button>
          </div>
        </div>
      </div>
    `;

    doc.getElementById(EDITOR_ID)?.remove();
    refreshPanelTheme();
    doc.body.appendChild(wrapper);

    const backdrop = wrapper.querySelector('.th-fav-editor-backdrop');
    const closeBtn = wrapper.querySelector('.th-fav-editor-close');
    const cancelBtn = wrapper.querySelector('.th-fav-editor-cancel');
    const saveBtn = wrapper.querySelector('.th-fav-editor-save');
    const titleInput = wrapper.querySelector('.th-fav-editor-title-input');
    const subtitleInput = wrapper.querySelector('.th-fav-editor-subtitle-input');
    const richInput = wrapper.querySelector('.th-fav-editor-rich');

    const close = () => {
      wrapper.remove();
    };

    backdrop.addEventListener('click', event => {
      event.stopPropagation();
      close();
    });
    closeBtn.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);

    let originalStyles = '';
    if (richInput && editRawText) {
      richInput.value = fav.message ?? '';
    } else if (richInput) {
      originalStyles = renderFavoriteMarkup(richInput, currentHtml, `#${EDITOR_ID} .th-fav-editor-rich`);
      richInput.querySelectorAll('img').forEach(img => {
        img.setAttribute('contenteditable', 'false');
        img.setAttribute('draggable', 'false');
      });
    }

    saveBtn.addEventListener('click', async () => {
      const newTitle = String(titleInput.value ?? '').trim();
      const newSubtitle = String(subtitleInput.value ?? '').trim();
      const newHtml = String(richInput?.innerHTML ?? '');

      fav.title = newTitle || `消息 #${fav.messageId}`;
      fav.subtitle = newSubtitle;
      fav.updatedAt = Date.now();

      if (editRawText) {
        fav.message = richInput.value;
        fav.previewText = null;
      } else {
        fav.messageHtml = safeFavoriteHtml(originalStyles + newHtml);
        fav.message = collapseWhitespace(stripTags(newHtml));
      }
      delete fav.editedMessage;
      delete fav.editedMessageHtml;
      delete fav.editedAt;
      delete fav.originalMessageHtml;
      delete fav.originalMessage;

      await updateFavoriteDB(fav);
      await reloadFavorites();
      close();
      if (state.modalVisible) void openReadingModal(fav, readingList);
    });

    setTimeout(() => {
      titleInput?.focus?.();
      titleInput?.select?.();
    }, 0);
  }

  function coerceTimestamp(value, fallback = 0) {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? num : fallback;
  }

  function normalizeFavoriteForSync(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const fav = { ...raw };

    delete fav.coverThumbnail;
    delete fav.hasImages;
    delete fav.__payloadLoaded;

    if (!fav.uuid) fav.uuid = generateUuid();

    const createdAt = coerceTimestamp(fav.createdAt, 0) || Date.now();
    fav.createdAt = createdAt;
    fav.updatedAt = coerceTimestamp(fav.updatedAt, createdAt);

    if (fav.deletedAt != null) {
      fav.deletedAt = coerceTimestamp(fav.deletedAt, 0) || Date.now();
    } else {
      fav.deletedAt = null;
    }

    return fav;
  }

  function normalizePreviewText(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.slice(0, PREVIEW_TEXT_MAX_LEN);
  }

  function toMetaFavoriteForSync(raw) {
    const fav = normalizeFavoriteForSync(raw);
    if (!fav) return null;

    if (fav.id != null) delete fav.id;

    FAVORITE_PAYLOAD_FIELDS.forEach(key => {
      if (hasOwn(fav, key)) delete fav[key];
    });

    const previewText = normalizePreviewText(fav.previewText);
    if (previewText) {
      fav.previewText = previewText;
    } else {
      delete fav.previewText;
    }

    return fav;
  }
  function downloadJsonFile(filename, data) {
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    doc.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return blob.size;
  }

  async function exportFavorites(options = {}) {
    const { mode = 'full', includeDeleted = false } = options ?? {};
    const resolvedMode = mode === 'meta' ? 'meta' : 'full';
    const includePayload = resolvedMode === 'full';

    const all = await getAllFavoritesDB({ includePayload });
    const favorites = all.filter(fav => includeDeleted || !fav?.deletedAt);

    const exportedFavorites =
      resolvedMode === 'meta'
        ? favorites.map(item => toMetaFavoriteForSync(item)).filter(Boolean)
        : favorites
            .map(item => {
              const norm = normalizeFavoriteForSync(item);
              if (!norm) return null;
              if (norm.id != null) delete norm.id;
              const previewText = normalizePreviewText(norm.previewText);
              if (previewText) {
                norm.previewText = previewText;
              } else {
                delete norm.previewText;
              }
              return norm;
            })
            .filter(Boolean);

    const payload = {
      format: 'th-chat-favorites-export',
      version: 1,
      mode: resolvedMode,
      exportedAt: Date.now(),
      favorites: exportedFavorites,
    };
    if (includePayload) {
      const ids = new Set(exportedFavorites.filter(fav => fav.readerRegexSetId && !fav.deletedAt).map(fav => fav.readerRegexSetId));
      const sets = await Promise.all(Array.from(ids, uuid => getFavoritePayloadByUuidDB(uuid)));
      if (sets.some(Boolean)) payload.readerRegexSets = sets.filter(Boolean);
      if (uploadedReaderRules.length) payload.sharedReaderRegex = uploadedReaderRules;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `chat-favorites-${resolvedMode}-${stamp}.json`;
    const sizeBytes = downloadJsonFile(filename, payload);

    if (notifier?.success) {
      const kb = Math.round((sizeBytes / 1024) * 10) / 10;
      notifier.success(`已导出 ${exportedFavorites.length} 条收藏（${kb} KB）`);
    }
  }

  async function exportFavoritesInteractive() {
    try {
      await exportFavorites({ mode: 'full', includeDeleted: true });
    } catch (error) {
      logger.error('[ChatSearch] export failed:', error);
      if (notifier?.error) notifier.error('导出失败，详见控制台。');
    }
  }

  function extractFavoritesFromImportPayload(payload) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object') return null;
    if (Array.isArray(payload.favorites)) return payload.favorites;
    return convertV1Backup(payload);
  }

  function pickJsonFile() {
    return new Promise(resolve => {
      const input = doc.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      input.style.display = 'none';

      const cleanup = () => {
        input.remove();
      };

      input.addEventListener(
        'change',
        () => {
          const file = input.files?.[0] ?? null;
          cleanup();
          resolve(file);
        },
        { once: true },
      );

      doc.body.appendChild(input);
      input.click();
    });
  }

  async function importFavoritesInteractive() {
    try {
      const file = await pickJsonFile();
      if (!file) return;

      const raw = await file.text();
      const parsed = JSON.parse(raw);
      const list = extractFavoritesFromImportPayload(parsed);
      const shared = normalizeReaderRules(parsed?.sharedReaderRegex ?? []);
      if (!Array.isArray(list)) {
        throw new Error('Invalid import file: favorites array not found');
      }

      const overwrite = await askConfirm(
        '导入策略：遇到同 uuid 冲突时，是否用导入数据覆盖本地？\n\n确定：覆盖本地\n取消：保留较新版本（推荐）',
      );

      await importReaderRuleSets(parsed?.readerRegexSets);
      const result = await importFavorites(list, { overwrite });
      if (shared.length) {
        const rules = overwrite
          ? excludeOverriddenReaderRules(uploadedReaderRules, shared).concat(shared)
          : uploadedReaderRules.concat(excludeOverriddenReaderRules(shared, uploadedReaderRules));
        await new Promise((resolve, reject) => {
          const tx = db.transaction([PAYLOAD_STORE_NAME], 'readwrite');
          tx.objectStore(PAYLOAD_STORE_NAME).put({ uuid: READER_REGEX_UPLOADS_ID, rules });
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        uploadedReaderRules = rules;
        readerHtmlCache.clear();
      }
      await reloadFavorites();

      if (notifier?.success) notifier.success(`导入完成：新增/更新 ${result.imported} 条，跳过 ${result.skipped} 条`);
    } catch (error) {
      logger.error('[ChatSearch] import failed:', error);
      if (notifier?.error) notifier.error('导入失败，详见控制台。');
    }
  }

  async function importFavorites(list, options = {}) {
    const { overwrite = false, keepExisting = false } = options ?? {};

    let imported = 0;
    let skipped = 0;

    for (const item of list) {
      const norm = normalizeFavoriteForSync(item);
      if (!norm) continue;
      if (norm.id != null) delete norm.id;

      const previewText = normalizePreviewText(norm.previewText);
      if (previewText) {
        norm.previewText = previewText;
      } else {
        delete norm.previewText;
      }

      const isDeleted = norm.deletedAt != null;
      if (isDeleted) {
        norm.hasImages = false;
        norm.coverThumbnail = null;
        FAVORITE_PAYLOAD_FIELDS.forEach(key => {
          if (hasOwn(norm, key)) delete norm[key];
        });
        delete norm.__payloadLoaded;
      }

      const existing = await getFavoriteByUuidDB(norm.uuid);
      if (existing?.id != null) {
        const localTime = coerceTimestamp(existing?.updatedAt, coerceTimestamp(existing?.createdAt, 0));
        const importTime = coerceTimestamp(norm?.updatedAt, coerceTimestamp(norm?.createdAt, 0));
        if (keepExisting || (!overwrite && localTime > importTime)) {
          skipped++;
          continue;
        }

        const merged = { ...existing, ...norm, id: existing.id };
        await updateFavoriteDB(merged);
        if (isDeleted && merged.uuid) {
          try {
            await deleteFavoritePayloadByUuidDB(merged.uuid);
          } catch (error) {
            logger.warn('[ChatSearch] failed to purge payload for imported deleted favorite:', error);
          }
        }
        imported++;
        continue;
      }

      try {
        await addFavoriteDB(norm);
      } catch (error) {
        // Another tab can migrate the same UUID between the lookup and the insert.
        if (!keepExisting || error?.name !== 'ConstraintError' || !await getFavoriteByUuidDB(norm.uuid)) throw error;
        skipped++;
        continue;
      }
      if (isDeleted && norm.uuid) {
        try {
          await deleteFavoritePayloadByUuidDB(norm.uuid);
        } catch (error) {
          logger.warn('[ChatSearch] failed to purge payload for imported deleted favorite:', error);
        }
      }
      imported++;
    }

    return { imported, skipped };
  }

  function buildUI() {
    const panel = doc.createElement('section');
    panel.id = PANEL_ID;
    panel.classList.add('th-hidden');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');

    const header = doc.createElement('div');
    header.className = 'th-chat-search-header';

    const tabs = doc.createElement('div');
    tabs.className = 'th-chat-search-tabs';
    const searchTab = doc.createElement('button');
    searchTab.type = 'button';
    searchTab.className = 'th-tab th-tab-active';
    searchTab.textContent = '搜索';
    searchTab.dataset.mode = 'search';
    const favTab = doc.createElement('button');
    favTab.type = 'button';
    favTab.className = 'th-tab';
    favTab.textContent = '收藏';
    favTab.dataset.mode = 'favorites';
    const galleryTab = doc.createElement('button');
    galleryTab.type = 'button';
    galleryTab.className = 'th-tab';
    galleryTab.textContent = '展馆';
    galleryTab.dataset.mode = 'gallery';
    tabs.appendChild(searchTab);
    tabs.appendChild(favTab);
    tabs.appendChild(galleryTab);
    header.appendChild(tabs);

    const headerActions = doc.createElement('div');
    headerActions.className = 'th-chat-search-header-actions';

    const actionsMenu = doc.createElement('div');
    actionsMenu.className = 'th-actions-menu';

    const moreBtn = createIconButton('fa-ellipsis', '更多');
    moreBtn.classList.add('th-actions-toggle');
    moreBtn.title = '更多操作';
    moreBtn.setAttribute('aria-expanded', 'false');
    actionsMenu.appendChild(moreBtn);

    const actionsPopover = doc.createElement('div');
    actionsPopover.id = `${PANEL_ID}-more`;
    actionsPopover.className = 'th-actions-popover';
    actionsPopover.setAttribute('role', 'group');
    actionsPopover.setAttribute('aria-label', '更多操作');
    actionsPopover.setAttribute('aria-hidden', 'true');
    moreBtn.setAttribute('aria-controls', actionsPopover.id);
    actionsMenu.appendChild(actionsPopover);

    const heightSetting = doc.createElement('div');
    heightSetting.className = 'th-panel-height-setting';
    const heightSlider = doc.createElement('input');
    heightSlider.id = `${PANEL_ID}-height`;
    heightSlider.type = 'range';
    heightSlider.min = String(PANEL_HEIGHT_MIN);
    heightSlider.max = String(PANEL_HEIGHT_DEFAULT);
    heightSlider.step = String(PANEL_HEIGHT_STEP);
    heightSlider.value = String(PANEL_HEIGHT_DEFAULT);
    try {
      const saved = Number(parentWin.localStorage.getItem(PANEL_HEIGHT_KEY));
      if (saved >= PANEL_HEIGHT_MIN && saved <= PANEL_HEIGHT_DEFAULT) heightSlider.value = String(saved);
    } catch {
      // The default stays available when browser preferences cannot be read.
    }
    const heightLabel = doc.createElement('label');
    heightLabel.htmlFor = heightSlider.id;
    heightLabel.textContent = '面板高度上限';
    const heightValue = doc.createElement('output');
    heightValue.setAttribute('for', heightSlider.id);
    heightValue.setAttribute('aria-hidden', 'true');
    const heightReset = doc.createElement('button');
    heightReset.type = 'button';
    heightReset.className = 'th-panel-height-reset';
    heightReset.textContent = '恢复默认';
    heightReset.setAttribute('aria-label', '恢复默认面板高度');
    heightSetting.append(heightLabel, heightValue, heightSlider, heightReset);
    actionsPopover.appendChild(heightSetting);

    const dataMenu = doc.createElement('div');
    dataMenu.className = 'th-actions-data';
    dataMenu.setAttribute('role', 'menu');
    dataMenu.setAttribute('aria-label', '收藏数据');
    actionsPopover.appendChild(dataMenu);

    const exportBtn = createIconButton('fa-download', '导出');
    exportBtn.title = '导出收藏数据（JSON，完整快照，含已删除记录）';
    exportBtn.setAttribute('role', 'menuitem');
    dataMenu.appendChild(exportBtn);

    const importBtn = createIconButton('fa-upload', '导入');
    importBtn.title = '导入收藏数据（JSON）';
    importBtn.setAttribute('role', 'menuitem');
    dataMenu.appendChild(importBtn);

    headerActions.appendChild(actionsMenu);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'th-chat-search-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭面板');
    headerActions.appendChild(closeBtn);
    header.appendChild(headerActions);

    panel.appendChild(header);

    const controls = doc.createElement('div');
    controls.className = 'th-chat-search-controls';

    const input = doc.createElement('input');
    input.id = INPUT_ID;
    input.type = 'text';
    input.placeholder = '搜索收藏标题或金句';
    input.setAttribute('aria-label', '搜索所有收藏的标题和金句');
    controls.appendChild(input);

    const searchBtn = createIconButton('fa-magnifying-glass', '搜索');
    controls.appendChild(searchBtn);

    panel.appendChild(controls);

    const counter = doc.createElement('div');
    counter.id = COUNTER_ID;
    counter.textContent = '就绪';
    panel.appendChild(counter);

    const results = doc.createElement('div');
    results.id = RESULT_ID;
    panel.appendChild(results);

    const emptyNotice = doc.createElement('div');
    emptyNotice.id = EMPTY_ID;
    emptyNotice.textContent = '请输入关键词开始搜索';
    panel.appendChild(emptyNotice);

    const panelBackdrop = doc.createElement('div');
    panelBackdrop.id = PANEL_BACKDROP_ID;
    panelBackdrop.setAttribute('aria-hidden', 'true');
    doc.body.append(panelBackdrop, panel);

    const modal = doc.createElement('div');
    modal.id = MODAL_ID;
    modal.className = 'th-reading-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    doc.body.appendChild(modal);

    elements = {
      panel,
      panelBackdrop,
      closeBtn,
      searchBtn,
      input,
      counter,
      results,
      emptyNotice,
      searchTab,
      favTab,
      galleryTab,
      controls,
      modal,
      heightSlider,
      heightValue,
      heightReset,
      exportBtn,
      importBtn,
      moreBtn,
      actionsMenu,
      actionsPopover,
    };
    applyPanelHeight();
  }

  function applyPanelHeight(persist = false) {
    const percent = elements.heightSlider.valueAsNumber;
    const label = `${percent}%`;
    doc.documentElement.style.setProperty('--th-panel-height-scale', String(percent / 100));
    elements.heightValue.textContent = label;
    elements.heightSlider.setAttribute('aria-valuetext', label);
    if (!persist) return;
    try {
      parentWin.localStorage.setItem(PANEL_HEIGHT_KEY, String(percent));
    } catch {
      // The adjusted height stays usable for the current session.
    }
  }

  function isActionsPopoverOpen() {
    return Boolean(elements?.actionsPopover?.classList?.contains('th-popover-open'));
  }

  function setActionsPopoverVisible(visible) {
    if (!elements?.actionsPopover || !elements?.moreBtn) {
      state.actionsPopoverOpen = false;
      return;
    }

    const restoreFocus = !visible && elements.actionsPopover.contains(doc.activeElement);
    elements.actionsPopover.classList.toggle('th-popover-open', visible);
    elements.actionsPopover.setAttribute('aria-hidden', visible ? 'false' : 'true');
    elements.moreBtn.setAttribute('aria-expanded', visible ? 'true' : 'false');
    state.actionsPopoverOpen = visible;
    if (restoreFocus) elements.moreBtn.focus();
  }

  function toggleActionsPopover(force) {
    const next = typeof force === 'boolean' ? force : !isActionsPopoverOpen();
    setActionsPopoverVisible(next);
  }

  function setEmptyMessage(message) {
    if (!elements) return;
    elements.emptyNotice.textContent = message || '';
    elements.emptyNotice.style.display = message ? 'block' : 'none';
  }

  function translateRole(role) {
    switch (role) {
      case 'user':
        return '用户';
      case 'assistant':
        return '角色';
      case 'system':
        return '系统';
      default:
        return role;
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function stripTags(value) {
    return String(value ?? '').replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ').replace(/<[^>]+>/g, ' ');
  }

  function collapseWhitespace(value) {
    return value.replace(/\s+/g, ' ').trim();
  }

  function getChatContainer() {
    return doc.querySelector('#chat') || doc.querySelector('#chatHistory') || doc.querySelector('.chat') || doc.body;
  }

  function getCurrentChatId() {
    const context = parentWin.SillyTavern?.getContext?.();
    const getChatId = context?.getCurrentChatId;
    return getChatId ? getChatId() : null;
  }

  function isFavoriteChat(fav) {
    const context = parentWin.SillyTavern.getContext();
    if (String(getCurrentChatId()) !== String(fav.chatId)) return false;
    if (fav.groupId) return String(context.groupId) === String(fav.groupId);
    if (!fav.characterAvatar || fav.characterAvatar === 'unknown') return true;
    return !context.groupId && context.characters?.[context.characterId]?.avatar === fav.characterAvatar;
  }

  async function addFavorite(messageId) {
    if (!state.helper) return;

    const context = parentWin.SillyTavern?.getContext?.();
    const message = state.helper.getChatMessages(`${messageId}`, { include_swipes: false })?.[0];
    if (!message) {
      if (notifier?.warning) notifier.warning('无法获取消息内容');
      return;
    }

    // Capture the live message before opening either prompt or loading image thumbnails.
    const chatId = context?.getCurrentChatId?.() ?? 'unknown';
    const groupId = context?.groupId ?? null;
    const characterId = context?.characterId ?? 'unknown';
    const character = groupId ? null : context?.characters?.[context?.characterId];
    const characterAvatar = character?.avatar || 'unknown';
    const characterName = character?.name || message.name || '未知';
    const chatName = context?.chatMetadata?.name || context?.name2 || '未知聊天';
    const capturedRules = captureReaderRules();
    let readerRegexDepth = 0;
    for (let index = messageId + 1; index < (context?.chat?.length ?? 0); index++) {
      if (!context.chat[index]?.is_system) readerRegexDepth++;
    }
    const imgSelector = `#chat .mes[mesid="${messageId}"] .mes_img_container img`;
    const messageImages = Array.from(doc.querySelectorAll(imgSelector), img => ({
      src: img.currentSrc || img.src,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
    }));

    const title = await askText('为这条收藏添加标题（可选）：');
    if (title === null) return;
    const subtitle = await askText('选填：输入消息金句或关键台词');
    if (subtitle === null) return;
    const [regexSet, images] = await Promise.all([makeReaderRuleSet(capturedRules), extractImagesData(messageImages)]);

    const now = Date.now();
    const fav = {
      uuid: generateUuid(),
      messageId: messageId,
      chatId: chatId,
      groupId: groupId,
      characterId: characterId,
      characterAvatar: characterAvatar,
      characterName: characterName,
      title: title.trim() || `消息 #${messageId}`,
      subtitle: subtitle.trim() || '',
      message: message.message,
      readerContentType: 'text',
      readerRegexSetId: regexSet?.uuid ?? null,
      readerRegexDepth,
      role: message.role,
      charName: message.name || '未知',
      chatName: chatName,
      images: images,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    await addFavoriteDB(fav, regexSet);
    if (regexSet) readerRuleSetCache.delete(regexSet.uuid);
    await reloadFavorites();

    if (notifier?.success) notifier.success('已添加到收藏');
  }

  function createHeartSvgIcon() {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '1em');
    svg.setAttribute('height', '1em');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');

    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z',
    );
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  function ensureMessageFavoriteButton(mesElement) {
    if (!mesElement || mesElement.nodeType !== 1) return false;

    const extraButtons = mesElement.querySelector('.extraMesButtons');
    if (!extraButtons) return false;

    if (extraButtons.querySelector(`.${MESSAGE_FAVORITE_BUTTON_CLASS}`)) return true;

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = `mes_button ${MESSAGE_FAVORITE_BUTTON_CLASS}`;
    button.title = '收藏';
    button.setAttribute('aria-label', '收藏');
    button.appendChild(createHeartSvgIcon());

    button.addEventListener('click', event => {
      try {
        event.preventDefault();
        event.stopPropagation();
      } catch {
        // ignore
      }

      const mes = button.closest('div.mes[mesid]') ?? mesElement.closest('div.mes[mesid]');
      const messageId = mes ? Number(mes.getAttribute('mesid')) : NaN;
      if (Number.isNaN(messageId)) return;
      void addFavorite(messageId).catch(error => {
        logger.error('[ChatSearch] failed to save favorite:', error);
        notifier?.error?.('收藏保存失败，请重试。');
      });
    });

    extraButtons.appendChild(button);
    return true;
  }

  function installMessageFavoriteButtons() {
    const chatContainer = getChatContainer();
    if (!chatContainer || chatContainer === doc.body) return;

    chatContainer.querySelectorAll('div.mes[mesid]').forEach(mes => {
      ensureMessageFavoriteButton(mes);
    });

    if (state.messageActionsObserver) {
      state.messageActionsObserver.disconnect();
      state.messageActionsObserver = null;
    }

    const MutationObserverCtor = parentWin.MutationObserver ?? MutationObserver;
    const observer = new MutationObserverCtor(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!node || node.nodeType !== 1) continue;
          if (typeof node.matches === 'function' && node.matches('div.mes[mesid]')) {
            ensureMessageFavoriteButton(node);
            continue;
          }
          if (node.matches('.extraMesButtons')) ensureMessageFavoriteButton(node.closest('div.mes[mesid]'));
          node.querySelectorAll?.('div.mes[mesid]').forEach(mes => ensureMessageFavoriteButton(mes));
        }
      }
    });

    observer.observe(chatContainer, { childList: true, subtree: true });
    state.messageActionsObserver = observer;
  }

  async function removeFavorite(favId) {
    const fav = state.favorites.find(f => f.id === favId);
    if (fav) {
      fav.deletedAt = Date.now();
      fav.updatedAt = fav.deletedAt;
      fav.hasImages = false;
      fav.coverThumbnail = null;
      FAVORITE_PAYLOAD_FIELDS.forEach(key => {
        if (hasOwn(fav, key)) delete fav[key];
      });
      delete fav.__payloadLoaded;
      await updateFavoriteDB(fav);
      if (fav.uuid) {
        try {
          await deleteFavoritePayloadByUuidDB(fav.uuid);
        } catch (error) {
          logger.warn('[ChatSearch] failed to purge payload for deleted favorite:', error);
        }
      }
    } else {
      await deleteFavoriteDB(favId);
    }
    await reloadFavorites();
  }

  async function editFavoriteTitle(favId) {
    const fav = state.favorites.find(f => f.id === favId);
    if (!fav) return;
    void openFavoriteEditor(fav);
  }

  async function getRenderedMessageContent(messageId, { freeze = true } = {}) {
    try {
      const chatContainer = getChatContainer();
      if (!chatContainer) return null;

      const mesElement = chatContainer.querySelector(`div.mes[mesid="${messageId}"]`);
      if (!mesElement) return null;

      const mesText = mesElement.querySelector('.mes_text');
      if (!mesText) return null;

      const snapshot = mesText.cloneNode(true);
      if (freeze) {
        markArchiveFormatting(mesText, snapshot);
        freezeRenderedAppearance(mesText, snapshot);
        snapshot.classList.remove('mes_text');
      }
      const frames = Array.from(mesText.querySelectorAll('iframe'));
      const media = Array.from(mesElement.querySelectorAll('.mes_img_container'))
        .filter(container => !mesText.contains(container))
        .map(container => container.outerHTML).join('');
      await Promise.all(Array.from(snapshot.querySelectorAll('iframe'), async (frame, index) => {
        const host = frame.closest(PREVIEW_HOST);
        const source = await readPreviewSource(frames[index], host ? previewCode(host) : '');
        replaceFavoriteFrame(frame, source);
      }));
      addPreviewSources(snapshot);
      const content = safeFavoriteHtml((freeze ? snapshot.outerHTML : snapshot.innerHTML) + media);
      if (frames.length && !snapshot.textContent.trim()
        && !snapshot.querySelector(`img, video, audio, ${FRAME_MARKER}`) && !media) return null;

      return content;
    } catch {
      return null;
    }
  }

  async function restoreFavoritePresentation(fav, html) {
    // Recover presentation lost by older versions without replacing edited snapshots.
    if (!html || !isFavoriteChat(fav)) return html;
    const saved = favoriteMarkup(html);
    if (saved.content.querySelector(`${FRAME_MARKER}, ${FROZEN_APPEARANCE}`)) return html;
    const sourceMessage = parentWin.SillyTavern.getContext().chat[fav.messageId]?.mes;
    if (sourceMessage !== fav.message) return html;
    const live = await getRenderedMessageContent(fav.messageId, { freeze: false });
    if (!live) return html;
    const liveMarkup = favoriteMarkup(live);
    const previews = Array.from(liveMarkup.content.querySelectorAll(FRAME_MARKER));
    if (previews.length) {
      const plain = favoriteMarkup(escapeHtml(fav.message).replace(/\r\n|\n|\r/g, '<br>'));
      if (plain.innerHTML.trim() === saved.innerHTML.trim()) return live;
      const stripped = liveMarkup.content.cloneNode(true);
      // An earlier snapshot removed inline frames and left relocated placeholders in place.
      stripped.querySelectorAll(FRAME_MARKER).forEach(marker => {
        if (marker.classList.contains('mes-code-preview-placeholder')) {
          marker.removeAttribute(FRAME_SOURCE);
          marker.hidden = true;
        } else marker.remove();
      });
      const withoutPreviews = doc.createElement('template');
      withoutPreviews.content.append(stripped);
      const liveStyles = takeFavoriteStyles(withoutPreviews).map(style => style.outerHTML);
      const savedStyles = takeFavoriteStyles(saved).map(style => style.outerHTML);
      if (savedStyles.every(style => liveStyles.includes(style))
        && withoutPreviews.innerHTML.trim() === saved.innerHTML.trim()) return live;
      return html;
    }
    if (saved.content.querySelector('style')) return html;
    const styles = takeFavoriteStyles(liveMarkup);
    if (liveMarkup.innerHTML.trim() !== saved.innerHTML.trim()) return html;
    return styles.map(style => style.outerHTML).join('') + html;
  }

  function processModalImages(modalElement, imagesData) {
    if (!imagesData?.length) return;

    const message = modalElement.querySelector('.th-modal-message');
    const legacyFrame = message.querySelector(READER_SIZE_FRAME);
    if (legacyFrame) {
      void frameLoads.get(legacyFrame)?.then(() => {
        if (legacyFrame.contentDocument?.body) applyImageFallbacks(legacyFrame.contentDocument.body);
      });
    } else {
      applyImageFallbacks(message);
    }

    function applyImageFallbacks(root) {
      const messageImages = root.querySelectorAll('.mes_img_container img');
      const imgs = messageImages.length ? messageImages : root.querySelectorAll('img');
      imgs.forEach((img, index) => {
        const imageData = imagesData[index];
        if (!imageData) return;

        const originalSrc = imageData.originalSrc;
        const thumbnail = imageData.thumbnail;

        readerImageThumbnails.set(img, thumbnail);
        img.src = originalSrc;

        const fallbackToThumbnail = () => {
          if (img.src !== thumbnail) img.src = thumbnail;
        };

        img.onerror = fallbackToThumbnail;

        const timeout = setTimeout(fallbackToThumbnail, 2000);
        img.onload = () => {
          clearTimeout(timeout);
          if (legacyFrame) fitFavoriteFrame(legacyFrame);
        };
      });
    }
  }

  function screenshotPages(content, frames, height, pageHeight) {
    if (height <= pageHeight) return [{ top: 0, height }];

    const origin = content.getBoundingClientRect().top;
    const occupied = [];
    const addContentBounds = (root, offset) => {
      const range = root.ownerDocument.createRange();
      const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = walker.nextNode())) {
        if (!textNode.data.trim() || textNode.parentElement?.closest('style, script')) continue;
        range.selectNodeContents(textNode);
        for (const rect of range.getClientRects()) {
          if (rect.height > 0) occupied.push([Math.floor(rect.top + offset), Math.ceil(rect.bottom + offset)]);
        }
      }
      root.querySelectorAll('img, svg, canvas, video').forEach(element => {
        const rect = element.getBoundingClientRect();
        if (rect.height > 0 && rect.height < pageHeight) {
          occupied.push([Math.floor(rect.top + offset), Math.ceil(rect.bottom + offset)]);
        }
      });
    };
    addContentBounds(content, -origin);
    for (const { frame, offset } of frames) {
      if (frame.contentDocument?.body) addContentBounds(frame.contentDocument.body, offset + frame.getBoundingClientRect().top - origin);
    }

    occupied.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [top, bottom] of occupied) {
      const previous = merged.at(-1);
      if (previous && previous[1] > top) previous[1] = Math.max(previous[1], bottom);
      else merged.push([top, bottom]);
    }

    const pages = [];
    let block = 0;
    for (let top = 0; top < height;) {
      let bottom = Math.min(height, top + pageHeight);
      while (block < merged.length && merged[block][1] <= bottom) block++;
      const crossing = merged[block];
      if (bottom < height && crossing && crossing[0] > top && crossing[0] < bottom) bottom = crossing[0];
      pages.push({ top, height: bottom - top });
      top = bottom;
    }
    return pages;
  }

  // Preserve the loaded frame styles, reading font, and open details in the export copy.
  function copyScreenshotFrames(source, copy, thumbnails) {
    for (const image of source.querySelectorAll('img')) {
      const thumbnail = readerImageThumbnails.get(image);
      if (thumbnail && image.src !== thumbnail) thumbnails.set(image.src, thumbnail);
    }
    const originalFrames = source.querySelectorAll(`${FRAME_MARKER} > iframe`);
    const copiedFrames = copy.querySelectorAll(`${FRAME_MARKER} > iframe`);
    originalFrames.forEach((frame, i) => {
      const frameDoc = frame.contentDocument;
      if (!frameDoc?.body || frameDoc.URL !== 'about:srcdoc') return;
      const html = frameDoc.documentElement.cloneNode(true);
      copyRenderedFrameControls(frameDoc, html);
      const selector = 'style[data-th-archive-theme]';
      const rules = frameDoc.head.querySelector(selector)?.sheet?.cssRules;
      if (rules?.length) html.querySelector(selector).textContent = Array.from(rules, rule => rule.cssText).join('\n');
      copyScreenshotFrames(frameDoc.body, html, thumbnails);
      html.querySelectorAll('img[loading="lazy"]').forEach(img => { img.loading = 'eager'; });
      copiedFrames[i].srcdoc = '<!doctype html>' + html.outerHTML;
    });
  }

  async function prepareScreenshotLayout(content, thumbnails, isCurrent) {
    const frameSelector = `${FRAME_MARKER} > iframe`;
    const deadline = Date.now() + 5000;
    const view = content.ownerDocument.defaultView;

    async function collectFrames(root) {
      const groups = await Promise.all(Array.from(root.querySelectorAll(frameSelector), async frame => {
        let frameDoc = frame.contentDocument;
        while (isCurrent() && Date.now() < deadline
          && (frameDoc?.URL !== 'about:srcdoc' || frameDoc.readyState === 'loading')) {
          await new Promise(resolve => view.setTimeout(resolve, 25));
          frameDoc = frame.contentDocument;
        }
        if (!isCurrent()) return [];
        if (frameDoc?.URL !== 'about:srcdoc' || !frameDoc.body) throw new Error('Screenshot frame did not load');
        return [frame, ...await collectFrames(frameDoc.body)];
      }));
      return groups.flat();
    }

    const frames = await collectFrames(content);
    if (!isCurrent()) return [];
    const roots = [content, ...frames.map(frame => frame.contentDocument.body)];
    const images = roots.flatMap(root => Array.from(root.querySelectorAll('img')));
    async function decode(assets, timeout) {
      if (!assets.length) return;
      let timer;
      try {
        await Promise.race([
          Promise.allSettled(assets.map(image => image.decode())),
          new Promise(resolve => { timer = view.setTimeout(resolve, timeout); }),
        ]);
      } finally {
        view.clearTimeout(timer);
      }
    }
    images.forEach(image => { if (image.loading === 'lazy') image.loading = 'eager'; });
    await decode(images, 1800);
    if (!isCurrent()) return [];
    const fallbackImages = images.filter(image => {
      const thumbnail = thumbnails.get(image.src);
      if (image.naturalWidth || !thumbnail) return false;
      image.removeAttribute('srcset');
      image.src = thumbnail;
      return true;
    });
    await decode(fallbackImages, 500);
    if (!isCurrent()) return [];
    await Promise.all([...new Set(roots.map(root => root.ownerDocument))].map(frameDoc => {
      frameDoc.body.getBoundingClientRect();
      return frameDoc.fonts.ready;
    }));
    if (!isCurrent()) return [];
    return frames;
  }

  function fixScreenshotQuotes(svg) {
    const style = svg.querySelector('style');
    if (style) style.textContent = style.textContent.replace(
      /(content:\s*)'((?:no-)?(?:open|close)-quote)'(?=;)/g, '$1$2');
  }

  async function exportModalAsImage(event) {
    if (state.screenshotInProgress || !state.modalVisible) return;
    const button = event.currentTarget;
    const readerContent = button.closest('.th-modal-content');
    const readerBody = readerContent?.querySelector('.th-modal-body');
    if (!readerBody) return;
    const modal = readerContent.closest(`#${MODAL_ID}`);
    const request = state.readingRequest;
    const isCurrent = () => state.modalVisible && state.readingRequest === request && readerContent.isConnected;

    state.screenshotInProgress = true;
    button.disabled = true;
    let stage;
    let progress;
    let savedPages = 0;
    try {
      const userName = parentWin.SillyTavern?.getContext?.()?.name1;
      const choice = userName
        ? await askText('导出截图选项：\n\n输入 1 - 替换用户名为 {{user}}\n输入 2 - 保持原用户名', '2')
        : '2';
      if (choice === null || !isCurrent()) return;

      progress = doc.createElement('div');
      progress.className = 'th-screenshot-progress';
      progress.setAttribute('role', 'status');
      progress.textContent = '正在准备截图…';
      doc.body.appendChild(progress);

      const screenshotLib = await loadScreenshotLib();
      await favoriteBodyLoads.get(readerBody);
      await Promise.all(favoriteFrames(readerBody).map(frame => frameLoads.get(frame)));
      await readingFontTasks.get(readerBody);
      if (!isCurrent()) return;

      const themeBg = parentWin.getComputedStyle(doc.body).getPropertyValue('--SmartThemeBlurTintColor').trim();
      const backgroundColor = opaqueThemeColor(doc, themeBg || parentWin.getComputedStyle(readerContent).backgroundColor);
      const isMobile = parentWin.innerWidth <= 768 && ('ontouchstart' in parentWin || parentWin.navigator.maxTouchPoints > 0);
      const scale = isMobile ? 1.5 : 2;
      const width = readerContent.offsetWidth;

      stage = doc.createElement('div');
      stage.inert = true;
      stage.setAttribute('aria-hidden', 'true');
      stage.style.cssText = 'position:fixed;left:-10000px;top:0;pointer-events:none;';
      const content = readerContent.cloneNode(true);
      const body = content.querySelector('.th-modal-body');
      content.querySelectorAll('.th-modal-toolbar, .th-modal-nav').forEach(element => element.remove());
      Object.assign(content.style, { width: width + 'px', boxSizing: 'border-box', overflow: 'visible',
        maxHeight: 'none', height: 'auto', animation: 'none' });
      Object.assign(body.style, { overflow: 'visible', maxHeight: 'none', quotes: 'none' });
      const thumbnails = new Map();
      copyScreenshotFrames(readerBody, body, thumbnails);
      stage.appendChild(content);
      // Keep the same reader-scoped CSS and inherited theme tokens.
      modal.appendChild(stage);

      const frames = await prepareScreenshotLayout(content, thumbnails, isCurrent);
      if (!isCurrent()) return;
      const roots = [body, ...frames.map(frame => frame.contentDocument.body)];
      if (choice === '1') {
        const pattern = new RegExp(escapeRegExp(userName), 'g');
        for (const root of roots) {
          const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (!node.parentElement?.closest('style, script')) node.data = node.data.replace(pattern, '{{user}}');
          }
        }
      }
      if (isMobile) body.querySelectorAll('img').forEach(img => img.style.setProperty('box-shadow', 'none'));
      for (const frame of frames.toReversed()) fitFavoriteFrame(frame);

      const offsets = new Map();
      const positionedFrames = frames.map(frame => {
        const offset = offsets.get(frame.ownerDocument.defaultView.frameElement) ?? 0;
        offsets.set(frame, offset + frame.getBoundingClientRect().top);
        return { frame, offset };
      });
      const height = content.offsetHeight;
      const pages = screenshotPages(content, positionedFrames, height, Math.floor(MAX_SCREENSHOT_HEIGHT_PX / scale));
      const basename = `favorite-${Date.now()}`;
      const options = { backgroundColor, scale, onCreateForeignObjectSvg: fixScreenshotQuotes };
      let renderPage;
      if (pages.length > 1) {
        try {
          renderPage = await preparePagedScreenshot(screenshotLib, content, { ...options, width, height });
        } catch (error) {
          logger.warn('[ChatSearch] could not prepare shared screenshot SVG:', error);
        }
      }
      if (!isCurrent()) return;

      for (const [index, page] of pages.entries()) {
        progress.textContent = pages.length === 1 ? '正在生成截图…' : `正在生成第 ${index + 1}/${pages.length} 张…`;
        await new Promise(resolve => parentWin.setTimeout(resolve, 0));
        let blob;
        if (renderPage) {
          try {
            blob = await renderPage(page);
          } catch (error) {
            logger.warn('[ChatSearch] page rasterization failed, retrying via the screenshot library:', error);
            renderPage = null;
          }
        }
        if (!blob) {
          if (!stage.isConnected || !isCurrent()) {
            if (savedPages) throw new Error('Screenshot source closed before remaining pages could be recovered');
            break;
          }
          const pageOptions = { ...options, type: 'image/png' };
          if (pages.length > 1) {
            pageOptions.width = width;
            pageOptions.height = page.height;
            pageOptions.onCloneNode = clone => clone.style.setProperty('height', `${height}px`, 'important');
            pageOptions.onCreateForeignObjectSvg = svg => {
              fixScreenshotQuotes(svg);
              const foreignObject = svg.querySelector('foreignObject');
              foreignObject.setAttribute('height', String(height));
              foreignObject.setAttribute('y', String(-page.top));
            };
          }
          blob = await screenshotLib.domToBlob(content, pageOptions);
          if (!isCurrent()) break;
        }
        if (!blob) throw new Error('Unable to encode PNG');
        const pageNumber = String(index + 1).padStart(Math.max(2, String(pages.length).length), '0');
        const fileName = pages.length > 1 ? `${basename}-${pageNumber}.png` : `${basename}.png`;
        progress.textContent = pages.length === 1 ? '正在保存截图…' : `正在保存第 ${index + 1}/${pages.length} 张…`;
        const result = await download(blob, fileName, 'image/png', { throwOnFailure: true });
        if (result?.delivered === false) break;
        savedPages++;
      }
    } catch (error) {
      logger.error('[ChatSearch] failed to export screenshot:', error);
      notifier?.error?.(savedPages ? `导出中断，已保存 ${savedPages} 张 PNG。` : '导出截图失败，详见控制台。');
    } finally {
      stage?.remove();
      progress?.remove();
      state.screenshotInProgress = false;
      const currentButton = doc.getElementById(MODAL_ID)?.querySelector('.th-modal-export');
      if (currentButton) currentButton.disabled = false;
    }
  }

  function closeReadingModal() {
    state.readingRequest++;
    archiveThemeObserver?.disconnect();
    archiveThemeObserver = null;
    doc.getElementById(MODAL_ID)?.classList.remove('th-modal-visible');
    state.modalVisible = false;
  }

  async function openReadingModal(fav, readingList = state.favorites) {
    const modal = doc.getElementById(MODAL_ID);
    if (!modal) return;
    const request = ++state.readingRequest;

    try {
      await hydrateFavoritePayload(fav);
    } catch (error) {
      logger.warn('[ChatSearch] failed to load favorite payload:', error);
    }

    const currentIndex = readingList.findIndex(f => f.id === fav.id);
    const hasPrev = currentIndex >= 0 && currentIndex < readingList.length - 1;
    const hasNext = currentIndex > 0;

    const timestamp = new Date(fav.createdAt).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    const subtitleHtml = fav.subtitle ? `<div class="th-modal-subtitle">${escapeHtml(fav.subtitle)}</div>` : '';

    const readerHtml = await renderedReaderMarkup(fav);
    let messageContent = readerHtml ?? buildFavoriteContentHtml(fav);
    if (!messageContent && readerHtml == null && fav.readerContentType !== 'text' && isFavoriteChat(fav)) {
      const renderedContent = await getRenderedMessageContent(fav.messageId);
      messageContent = renderedContent || fav.message || '';
    }

    if (!messageContent) {
      const previewText = normalizePreviewText(fav.previewText);
      if (previewText) {
        const previewHtml = escapeHtml(previewText).replace(/\r\n|\n|\r/g, '<br>');
        messageContent = `
          <div class="th-fav-edited-text">${previewHtml}</div>
          <div style="opacity:0.75;margin-top:8px;"><em>（精简收藏：点击“定位”可从聊天记录加载正文，或用“导入”导入完整收藏。）</em></div>
        `;
      } else {
        messageContent = `<em>（该收藏未包含正文。点击“定位”从聊天记录加载，或用“导入”导入完整收藏。）</em>`;
      }
    }

    if (readerHtml == null) messageContent = await restoreFavoritePresentation(fav, messageContent);
    if (request !== state.readingRequest || !modal.isConnected) return;

    const prevBtnHtml = `
      <button class="th-modal-nav th-modal-nav-prev" aria-label="上一条收藏" ${!hasPrev ? 'disabled' : ''}>
        <i class="fa-solid fa-chevron-left"></i>
      </button>
    `;

    const nextBtnHtml = `
      <button class="th-modal-nav th-modal-nav-next" aria-label="下一条收藏" ${!hasNext ? 'disabled' : ''}>
        <i class="fa-solid fa-chevron-right"></i>
      </button>
    `;

    modal.innerHTML = `
      <div class="th-modal-backdrop"></div>
      <div class="th-modal-content">
        <div class="th-modal-toolbar">
          <div class="th-modal-font-controls">
            <div class="th-modal-size-controls" role="group" aria-label="阅读字号">
              <span class="th-modal-font-label" aria-hidden="true">字号</span>
              <button type="button" data-th-reading-step="-1" aria-label="缩小字号" title="缩小字号">−</button>
              <button type="button" data-th-reading-reset aria-label="当前字号 100%，恢复默认字号" title="恢复默认字号">100%</button>
              <button type="button" data-th-reading-step="1" aria-label="放大字号" title="放大字号">+</button>
            </div>
            <button type="button" data-th-reading-font aria-label="阅读字体" title="阅读字体">字体</button>
            <button type="button" data-th-reading-regex aria-label="阅读正则" title="阅读正则">正则</button>
          </div>
          <div class="th-modal-toolbar-actions" role="group" aria-label="收藏阅读操作">
            <button type="button" class="th-modal-load" aria-label="定位到原消息" title="定位到原消息">
              <i class="fa-solid fa-location-arrow" aria-hidden="true"></i>
            </button>
            <button type="button" class="th-modal-edit" aria-label="编辑收藏" title="编辑收藏">
              <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
            </button>
            <button type="button" class="th-modal-export" aria-label="导出截图" title="导出截图">
              <i class="fa-solid fa-download" aria-hidden="true"></i>
            </button>
            <button type="button" class="th-modal-close" aria-label="关闭" title="关闭">&times;</button>
          </div>
        </div>
        ${prevBtnHtml}
        ${nextBtnHtml}
        <div class="th-modal-body">
          <h2 class="th-modal-title">${escapeHtml(fav.title)}</h2>
          ${subtitleHtml}
          <div class="th-modal-message"></div>
          <div class="th-modal-meta">
            <div class="th-modal-source">${escapeHtml(fav.charName || '未知')} 来信</div>
            <div class="th-modal-time">${timestamp}</div>
          </div>
        </div>
      </div>
    `;

    const message = modal.querySelector('.th-modal-message');
    renderFavoriteMarkup(message, messageContent, `#${MODAL_ID} .th-modal-message`, fav);
    attachReadingSize(modal);
    modal.querySelector('[data-th-reading-font]').addEventListener('click', () => void openReadingFontDialog());
    modal.querySelector('[data-th-reading-regex]').addEventListener('click', () => void configureReaderRegex(fav, readingList));

    const closeBtn = modal.querySelector('.th-modal-close');
    const exportBtn = modal.querySelector('.th-modal-export');
    const editBtn = modal.querySelector('.th-modal-edit');
    const loadBtn = modal.querySelector('.th-modal-load');
    const backdrop = modal.querySelector('.th-modal-backdrop');
    const prevBtn = modal.querySelector('.th-modal-nav-prev');
    const nextBtn = modal.querySelector('.th-modal-nav-next');

    closeBtn.addEventListener('click', closeReadingModal);
    exportBtn.disabled = state.screenshotInProgress;
    exportBtn.addEventListener('click', exportModalAsImage);
    editBtn.addEventListener('click', () => void openFavoriteEditor(fav, readingList));
    loadBtn?.addEventListener('click', async () => {
      const floor = await jumpToMessageWithAutoLoad(fav.messageId, fav.chatId, fav.characterAvatar, {
        groupId: fav.groupId,
        fallbackText: fav.previewText ?? fav.message ?? '',
      });
      if (floor == null || hasAnyPayloadFields(fav) || !isFavoriteChat(fav)) return;

      const renderedContent = await getRenderedMessageContent(floor);
      if (!renderedContent) {
        if (notifier?.warning) notifier.warning('未能从聊天记录加载正文，请先打开对应聊天后重试。');
        return;
      }

      fav.messageHtml = String(renderedContent);
      fav.message = collapseWhitespace(stripTags(fav.messageHtml));

      const previewText = normalizePreviewText(fav.previewText ?? fav.message);
      if (previewText) fav.previewText = previewText;

      try {
        await updateFavoriteDB(fav);
      } catch (error) {
        logger.warn('[ChatSearch] save loaded favorite failed:', error);
      }

      void openReadingModal(fav, readingList);
    });
    backdrop.addEventListener('click', event => {
      event.stopPropagation();
      closeReadingModal();
    });

    if (hasPrev) {
      prevBtn.addEventListener('click', () => {
        void openReadingModal(readingList[currentIndex + 1], readingList);
      });
    }

    if (hasNext) {
      nextBtn.addEventListener('click', () => {
        void openReadingModal(readingList[currentIndex - 1], readingList);
      });
    }

    refreshPanelTheme();
    modal.classList.add('th-modal-visible');
    state.modalVisible = true;
    processModalImages(modal, fav.images);
    const body = modal.querySelector('.th-modal-body');
    const bodyLoaded = ensureVisibleFavoriteBody(message, fav).then(() => {
      if (body.isConnected && state.modalVisible) {
        applyArchiveProseTheme(message);
        watchArchiveTheme(message, fav);
        applyReadingFont(body);
      }
    });
    favoriteBodyLoads.set(body, bodyLoaded);
  }

  function resolveMessageIdByPreview(chat, preview, originalFloor) {
    const needle = collapseWhitespace(preview).trim().toLowerCase();
    const tokens = [needle, needle.slice(0, 80), needle.slice(0, 50), needle.slice(0, 32)].filter(token => token.length >= 12);
    if (!tokens.length) return null;

    let best = null;
    let distance = Infinity;
    for (let i = 0; i < chat.length; i++) {
      const text = collapseWhitespace(String(chat[i]?.mes ?? '')).toLowerCase();
      if (!tokens.some(token => text.includes(token))) continue;
      const currentDistance = Math.abs(i - originalFloor);
      if (currentDistance < distance) {
        best = i;
        distance = currentDistance;
      }
    }
    return best;
  }

  async function jumpToMessageWithAutoLoad(messageId, chatId = null, characterAvatar = null, options = {}) {
    if (state.jumpInProgress) {
      notifier?.info?.('正在跳转中，请稍候…');
      return null;
    }
    const parsed = Number(messageId);
    if (messageId == null || !Number.isInteger(parsed) || parsed < 0) {
      notifier?.error?.('无效的楼层号');
      return null;
    }

    state.jumpInProgress = true;
    try {
      let context = parentWin.SillyTavern.getContext();
      const groupId = options.groupId || null;
      if (chatId && chatId !== 'unknown' && !isFavoriteChat({ chatId, characterAvatar, groupId })) {
        if (groupId != null) await context.openGroupChat(String(groupId), String(chatId));
        else if (characterAvatar && characterAvatar !== 'unknown') await context.openCharacterChat(String(chatId), characterAvatar);
        if (!isFavoriteChat({ chatId, characterAvatar, groupId })) {
          notifier?.warning?.('未能打开来源聊天。');
          return null;
        }
        context = parentWin.SillyTavern.getContext();
      }

      const chat = context.chat;
      const floor = chat[parsed] ? parsed : resolveMessageIdByPreview(chat, String(options.fallbackText ?? ''), parsed);
      if (floor == null) {
        notifier?.warning?.(`目标楼层 #${parsed} 超出该聊天长度（共 ${chat.length} 楼）。可能该存档已被覆盖/删除，或楼层号发生变化。`);
        return null;
      }

      // Let TT load the target through its own chat projection, including virtualized history.
      await context.executeSlashCommandsWithOptions(`/chat-jump ${floor}`);
      const target = getChatContainer()?.querySelector(`div.mes[mesid="${floor}"]`);
      if (!target) return null;

      if (state.highlightTimer) clearTimeout(state.highlightTimer);
      state.highlightedElement?.classList.remove('th-chat-search-target');
      target.classList.add('th-chat-search-target');
      state.highlightedElement = target;
      state.highlightTimer = setTimeout(() => {
        target.classList.remove('th-chat-search-target');
        state.highlightedElement = null;
        state.highlightTimer = null;
      }, 2600);
      return floor;
    } catch (error) {
      logger.error('[ChatSearch] failed to jump to message:', error);
      notifier?.error?.('跳转失败，请打开来源聊天后重试。');
      return null;
    } finally {
      state.jumpInProgress = false;
    }
  }

  function highlightSearchText(target, text, pattern) {
    let start = 0;
    for (const match of text.matchAll(pattern)) {
      const mark = doc.createElement('mark');
      mark.textContent = match[0];
      target.append(text.slice(start, match.index), mark);
      start = match.index + match[0].length;
    }
    target.append(text.slice(start));
  }

  function createFavoriteSearchRow(fav, readingList, pattern) {
    const row = doc.createElement('article');
    row.className = 'th-chat-search-result';
    row.dataset.favoriteId = String(fav.id);

    const header = doc.createElement('div');
    header.className = 'th-chat-search-result-header';
    const title = doc.createElement('span');
    title.className = 'th-chat-search-result-title';
    highlightSearchText(title, String(fav.title || '收藏'), pattern);
    const badge = doc.createElement('span');
    badge.className = 'th-badge';
    badge.textContent = '收藏';
    header.append(title, badge);
    row.appendChild(header);

    if (fav.subtitle) {
      const subtitle = doc.createElement('div');
      subtitle.className = 'th-fav-subtitle';
      highlightSearchText(subtitle, String(fav.subtitle), pattern);
      row.appendChild(subtitle);
    }

    const source = doc.createElement('div');
    source.className = 'th-card-subtitle';
    source.textContent = [getFavoriteGallerySubtitle(fav),
      fav.messageId == null ? '' : `#${fav.messageId}`].filter(Boolean).join(' · ');
    if (source.textContent) row.appendChild(source);

    const open = () => void openReadingModal(fav, readingList);
    const button = createIconButton('fa-eye', '查看收藏');
    button.addEventListener('click', event => {
      event.stopPropagation();
      open();
    });
    const actions = doc.createElement('div');
    actions.className = 'th-chat-search-result-actions';
    actions.appendChild(button);
    row.appendChild(actions);
    row.addEventListener('click', open);
    return row;
  }

  function renderResults(favorites, keywords) {
    if (!elements) return;

    elements.results.innerHTML = '';

    if (!keywords.length) {
      elements.counter.textContent = '就绪';
      setEmptyMessage('输入标题或金句，搜索所有聊天中的收藏');
      return;
    }

    if (!favorites.length) {
      elements.counter.textContent = '无结果';
      setEmptyMessage('未找到匹配的收藏');
      return;
    }

    const groups = groupFavoritesByCharacter(favorites);
    elements.counter.textContent = `${favorites.length} 条收藏 · ${groups.length} 个角色`;
    setEmptyMessage('');

    const pattern = new RegExp(keywords.slice().sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'), 'gi');
    for (const group of groups) {
      const section = doc.createElement('section');
      section.className = 'th-favorite-search-group';
      const heading = doc.createElement('h3');
      heading.textContent = group.name;
      section.appendChild(heading);
      const readingList = group.favorites.slice().reverse();
      for (const favorite of group.favorites) {
        section.appendChild(createFavoriteSearchRow(favorite, readingList, pattern));
      }
      elements.results.appendChild(section);
    }
  }

  function animateListItem(item, index, delay = 30) {
    if (index >= 8) return;
    item.classList.add('th-animate-in');
    item.style.animationDelay = index * delay + 'ms';
  }

  function renderFavorites() {
    if (!elements) return;

    elements.results.innerHTML = '';

    if (!state.favorites.length) {
      elements.counter.textContent = '暂无收藏';
      setEmptyMessage('点击消息右侧的收藏按钮即可收藏');
      return;
    }

    elements.counter.textContent = `共 ${state.favorites.length} 条收藏`;
    setEmptyMessage('');

    state.favorites
      .slice()
      .reverse()
      .forEach((fav, index) => {
        const row = doc.createElement('article');
        row.className = 'th-chat-search-result';
        animateListItem(row, index);
        row.style.position = 'relative';

        const editIcon = doc.createElement('i');
        editIcon.className = 'fa-solid fa-pen th-edit-icon';
        editIcon.title = '编辑收藏';
        editIcon.style.position = 'absolute';
        editIcon.style.top = '10px';
        editIcon.style.right = '10px';
        editIcon.style.margin = '0';
        row.appendChild(editIcon);

        const header = doc.createElement('div');
        header.className = 'th-chat-search-result-header';

        const title = doc.createElement('span');
        title.className = 'th-chat-search-result-title';
        title.textContent = `#${fav.messageId} · ${fav.title}`;
        header.appendChild(title);

        const roleBadge = doc.createElement('span');
        roleBadge.className = 'th-badge';
        roleBadge.textContent = translateRole(fav.role);
        header.appendChild(roleBadge);

        row.appendChild(header);

        if (fav.subtitle) {
          const subtitle = doc.createElement('div');
          subtitle.className = 'th-fav-subtitle';
          subtitle.textContent = fav.subtitle;
          row.appendChild(subtitle);
        }

        const actions = doc.createElement('div');
        actions.className = 'th-chat-search-result-actions';

        const jumpBtn = createIconButton('fa-location-arrow', '跳转');
        const delBtn = createIconButton('fa-trash', '删除');

        actions.appendChild(jumpBtn);
        actions.appendChild(delBtn);
        row.appendChild(actions);

        editIcon.addEventListener('click', e => {
          e.stopPropagation();
          editFavoriteTitle(fav.id);
        });

        jumpBtn.addEventListener('click', e => {
          e.stopPropagation();
          void jumpToMessageWithAutoLoad(fav.messageId);
        });

        delBtn.addEventListener('click', async e => {
          e.stopPropagation();
          if (await askConfirm('确定删除这条收藏？')) {
            await removeFavorite(fav.id);
          }
        });

        row.addEventListener('click', () => void openReadingModal(fav));

        elements.results.appendChild(row);
      });
  }

  function isPanelVisible(panel = elements) {
    return panel?.panel.classList.contains('th-visible') ?? false;
  }

  function isCurrentPanelRequest(panel, mode, request) {
    return elements === panel && isPanelVisible(panel) && panel.panel.isConnected
      && state.currentMode === mode && state.panelRequest === request;
  }

  function renderFavoriteReadError(error) {
    logger.error('[ChatSearch] favorite list read failed:', error);
    elements.results.replaceChildren();
    elements.counter.textContent = '读取收藏失败';
    setEmptyMessage('读取收藏失败，请重试');
  }

  async function reloadFavorites() {
    const panel = elements;
    if (!isPanelVisible(panel)) return;
    const mode = state.currentMode;
    if (mode === 'search') return performSearch();

    const request = ++state.panelRequest;
    try {
      if (mode === 'favorites') {
        const chatId = getCurrentChatId();
        const favorites = chatId ? await getFavoritesByChatIdDB(chatId) : [];
        if (!isCurrentPanelRequest(panel, mode, request)) return;
        if (chatId !== getCurrentChatId()) return reloadFavorites();
        state.favorites = favorites.filter(fav => !fav.deletedAt && isFavoriteChat(fav));
        renderFavorites();
      } else if (mode === 'gallery') {
        const favorites = await getAllFavoritesDB({ includePayload: false });
        if (!isCurrentPanelRequest(panel, mode, request)) return;
        state.favorites = favorites.filter(fav => !fav.deletedAt);
        if (state.selectedCharacter) renderCharacterDetail(state.selectedCharacter);
        else renderGalleryList();
      }
    } catch (error) {
      if (isCurrentPanelRequest(panel, mode, request)) renderFavoriteReadError(error);
    }
  }

  function getFavoriteGallerySubtitle(fav) {
    const chatName = String(fav.chatName || '').trim();
    const chatId = String(fav.chatId || '').trim();
    return [...new Set([chatName, chatId].filter(value => value && value !== 'unknown'))].join(' · ');
  }

  function groupFavoritesByCharacter(favorites = state.favorites) {
    const characters = parentWin.SillyTavern.getContext().characters ?? [];
    const characterNames = new Map(Object.values(characters).filter(Boolean).map(character => [character.avatar, character.name]));
    const grouped = new Map();
    const newestFirst = favorites.slice().sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    for (const fav of newestFirst) {
      const avatar = fav.characterAvatar && fav.characterAvatar !== 'unknown' ? fav.characterAvatar : '';
      const ownerName = fav.groupId ? '' : characterNames.get(avatar);
      const name = String(fav.characterName || ownerName || fav.charName || '').trim() || '未知';
      if (!grouped.has(name)) {
        grouped.set(name, {
          key: name,
          name,
          favorites: [],
          lastFavoriteDate: fav.createdAt,
          coverImage: null,
          characterAvatar: '',
        });
      }
      const group = grouped.get(name);
      group.favorites.push(fav);
      group.coverImage ||= fav.coverThumbnail;
      group.characterAvatar ||= avatar;
    }
    return [...grouped.values()];
  }

  async function renderGalleryList() {
    if (!elements) return;
    elements.results.innerHTML = '';
    state.selectedCharacter = null;

    const characters = groupFavoritesByCharacter();
    if (!characters.length) {
      elements.counter.textContent = '暂无展馆内容';
      setEmptyMessage('收藏消息后将在此展示');
      return;
    }

    elements.counter.textContent = `共 ${characters.length} 个角色`;
    setEmptyMessage('');

    const listContainer = doc.createElement('div');
    listContainer.className = 'th-gallery-list';

    characters.forEach((char, index) => {
      const card = doc.createElement('div');
      card.className = 'th-character-card';
      animateListItem(card, index, 50);

      const date = new Date(char.lastFavoriteDate);
      const dateDiv = doc.createElement('div');
      dateDiv.className = 'th-card-date';
      dateDiv.innerHTML = `
        <div class="th-card-date-day">${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(
        2,
        '0',
      )}</div>
        <div class="th-card-date-year">${date.getFullYear()}</div>
      `;

      const content = doc.createElement('div');
      content.className = 'th-card-content';
      content.innerHTML = `
        <div class="th-card-title">${escapeHtml(char.name)}</div>
        <div class="th-card-subtitle">${char.favorites.length} 条收藏</div>
      `;

      card.appendChild(dateDiv);
      card.appendChild(content);
      if (char.coverImage || char.characterAvatar) {
        const coverImg = doc.createElement('img');
        coverImg.className = 'th-card-cover';
        coverImg.alt = '封面';
        coverImg.loading = 'lazy';
        coverImg.decoding = 'async';
        coverImg.src = char.coverImage || `/characters/${char.characterAvatar}`;
        card.appendChild(coverImg);
      }

      card.addEventListener('click', () => {
        state.selectedCharacter = char.key;
        renderCharacterDetail(char.key);
      });

      listContainer.appendChild(card);
    });

    elements.results.appendChild(listContainer);
  }

  async function renderCharacterDetail(groupKey) {
    if (!elements) return;
    elements.results.innerHTML = '';

    const characters = groupFavoritesByCharacter();
    const char = characters.find(c => c.key === groupKey);
    if (!char) {
      renderGalleryList();
      return;
    }

    const backBtn = doc.createElement('button');
    backBtn.className = 'th-gallery-back';
    backBtn.innerHTML = '<i class="fa-solid fa-arrow-left"></i><span>返回</span>';
    backBtn.addEventListener('click', backFromGallery);

    elements.counter.textContent = `${char.name} (${char.favorites.length} 条收藏)`;
    elements.results.appendChild(backBtn);

    const sortedFavs = char.favorites;
    const readingList = sortedFavs.slice().reverse();

    sortedFavs.forEach((fav, index) => {
      const card = doc.createElement('div');
      card.className = 'th-favorite-card-horizontal';
      animateListItem(card, index);

      const wrapper = doc.createElement('div');
      wrapper.className = 'th-card-wrapper';

      const content = doc.createElement('div');
      content.className = 'th-card-content';

      const date = new Date(fav.createdAt);
      const timestamp = date.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });

      const subtitleHtml = fav.subtitle ? `<div class="th-fav-subtitle">${escapeHtml(fav.subtitle)}</div>` : '';
      const source = getFavoriteGallerySubtitle(fav);
      content.innerHTML = `
        <div class="th-card-title">${escapeHtml(fav.title)}</div>
        ${subtitleHtml}
        <div class="th-card-subtitle">${escapeHtml([source, timestamp].filter(Boolean).join(' · '))}</div>
      `;

      wrapper.appendChild(content);

      if (fav.coverThumbnail) {
        const img = doc.createElement('img');
        img.className = 'th-card-cover-large';
        img.alt = '消息图片';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = fav.coverThumbnail;
        wrapper.appendChild(img);
      }

      const actions = doc.createElement('div');
      actions.className = 'th-gallery-actions';

      const jumpBtn = createIconButton('fa-location-arrow', '跳转');
      const delBtn = createIconButton('fa-trash', '删除');

      jumpBtn.addEventListener('click', e => {
        e.stopPropagation();
        void jumpToMessageWithAutoLoad(fav.messageId, fav.chatId, fav.characterAvatar, {
          groupId: fav.groupId,
          fallbackText: fav.previewText ?? '',
        });
      });

      delBtn.addEventListener('click', async e => {
        e.stopPropagation();
        if (await askConfirm('确定删除这条收藏？')) {
          await removeFavorite(fav.id);
        }
      });

      actions.appendChild(jumpBtn);
      actions.appendChild(delBtn);

      card.addEventListener('click', () => void openReadingModal(fav, readingList));

      card.appendChild(wrapper);
      card.appendChild(actions);

      elements.results.appendChild(card);
    });
  }

  function switchMode(mode) {
    if (!elements) return;
    state.readingRequest++;
    if (state.currentMode !== mode) {
      elements.results.replaceChildren();
      elements.counter.textContent = '正在读取…';
      setEmptyMessage('');
      state.currentMode = mode;
    }

    elements.searchTab.classList.toggle('th-tab-active', mode === 'search');
    elements.favTab.classList.toggle('th-tab-active', mode === 'favorites');
    elements.galleryTab.classList.toggle('th-tab-active', mode === 'gallery');

    if (mode === 'search') {
      elements.controls.style.display = '';
      void performSearch();
    } else if (mode === 'favorites') {
      elements.controls.style.display = 'none';
      state.selectedCharacter = null;
      void reloadFavorites();
    } else if (mode === 'gallery') {
      elements.controls.style.display = 'none';
      state.selectedCharacter = null;
      void reloadFavorites();
    }
  }

  function togglePanel(force, focusInput = false) {
    if (!elements) return;
    const visible = elements.panel.classList.contains('th-visible');
    const nextState = typeof force === 'boolean' ? force : !visible;
    if (nextState) refreshPanelTheme();
    elements.panel.classList.toggle('th-visible', nextState);
    elements.panel.classList.toggle('th-hidden', !nextState);
    setActionsPopoverVisible(false);

    if (!nextState) {
      state.readingRequest++;
      state.panelRequest++;
    } else {
      if (!visible) void reloadFavorites();
      if (focusInput && state.currentMode === 'search') {
        const panel = elements;
        parentWin.requestAnimationFrame(() => {
          if (elements !== panel || !isPanelVisible(panel) || state.currentMode !== 'search') return;
          panel.input.focus();
          panel.input.select();
        });
      }
    }
  }

  function openPanel(focusInput = false) {
    togglePanel(true, focusInput);
  }

  function closePanel() {
    togglePanel(false);
  }

  function backFromGallery() {
    state.readingRequest++;
    renderGalleryList();
  }

  function backFromPanel() {
    if (isActionsPopoverOpen()) {
      setActionsPopoverVisible(false);
    } else if (state.currentMode === 'gallery' && state.selectedCharacter) {
      backFromGallery();
    } else {
      closePanel();
    }
  }

  async function performSearch() {
    const panel = elements;
    if (!isPanelVisible(panel) || state.currentMode !== 'search') return;

    const request = ++state.panelRequest;
    const raw = panel.input.value.trim();
    const keywords = raw.toLowerCase().split(/\s+/).filter(Boolean);
    if (!raw) {
      renderResults([], keywords);
      return;
    }

    const isCurrent = () => isCurrentPanelRequest(panel, 'search', request) && panel.input.value.trim() === raw;
    try {
      const allFavorites = await getAllFavoritesDB({ includePayload: false });
      if (!isCurrent()) return;
      const favorites = allFavorites.filter(fav => {
        const text = (fav.title ?? '') + '\n' + (fav.subtitle ?? '');
        const searchable = text.toLowerCase();
        return !fav.deletedAt && keywords.every(term => searchable.includes(term));
      });
      renderResults(favorites, keywords);
    } catch (error) {
      if (isCurrent()) renderFavoriteReadError(error);
    }
  }

  function attachHandlers() {
    if (!elements) return;

    elements.closeBtn.addEventListener('click', () => closePanel());
    elements.panelBackdrop.addEventListener('click', event => {
      event.stopPropagation();
      backFromPanel();
    });
    elements.moreBtn.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      toggleActionsPopover();
    });
    elements.heightSlider.addEventListener('input', () => applyPanelHeight(true));
    elements.heightReset.addEventListener('click', () => {
      elements.heightSlider.value = String(PANEL_HEIGHT_DEFAULT);
      applyPanelHeight(true);
    });
    elements.exportBtn.addEventListener('click', () => {
      setActionsPopoverVisible(false);
      void exportFavoritesInteractive();
    });
    elements.importBtn.addEventListener('click', () => {
      setActionsPopoverVisible(false);
      void importFavoritesInteractive();
    });
    elements.searchBtn.addEventListener('click', performSearch);

    elements.searchTab.addEventListener('click', () => switchMode('search'));
    elements.favTab.addEventListener('click', () => switchMode('favorites'));
    elements.galleryTab.addEventListener('click', () => switchMode('gallery'));

    elements.input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        performSearch();
      }
    });

    elements.panel.addEventListener('click', event => {
      if (isActionsPopoverOpen() && !elements.actionsMenu.contains(event.target)) setActionsPopoverVisible(false);
    });

    state.keydownHandler = event => {
      const visible = elements.panel.classList.contains('th-visible');

      if (event.key === 'Escape' && !doc.querySelector('dialog[open]')) {
        const editor = doc.getElementById(EDITOR_ID);
        if (editor) editor.remove();
        else if (state.modalVisible) closeReadingModal();
        else if (visible) backFromPanel();
        else return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyF') {
        event.preventDefault();
        openPanel(true);
      }
    };
    doc.addEventListener('keydown', state.keydownHandler, true);

    const chatContainer = getChatContainer();
    if (chatContainer) {
      installMessageFavoriteButtons();
    }
  }

  let screenshotLibLoad = null;

  function loadScreenshotLib() {
    const lib = window.modernScreenshot || parentWin.modernScreenshot;
    if (lib) return Promise.resolve(lib);
    if (screenshotLibLoad) return screenshotLibLoad;

    // Load the packaged browser build so PNG export also works offline.
    screenshotLibLoad = new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = new URL('./vendor/modern-screenshot-4.7.0.js', import.meta.url).href;
      function fail(message) {
        script.remove();
        reject(new Error(message));
      }
      script.onload = () => {
        const loadedLib = window.modernScreenshot || parentWin.modernScreenshot;
        if (loadedLib) resolve(loadedLib);
        else fail('modern-screenshot loaded but global not found');
      };
      script.onerror = () => fail('Failed to load modern-screenshot');
      doc.head.appendChild(script);
    }).catch(error => {
      screenshotLibLoad = null;
      throw error;
    });
    return screenshotLibLoad;
  }

  async function init() {
    state.helper = createTavernChatHelper(() => parentWin.SillyTavern.getContext());
    await initDB();
    try {
      const saved = await getFavoritePayloadByUuidDB(READER_REGEX_UPLOADS_ID);
      uploadedReaderRules = normalizeReaderRules(saved?.rules ?? []);
    } catch (error) {
      logger.warn('[ChatSearch] failed to load reader regex:', error);
    }
    try {
      await migrateV1Favorites(db, STORE_NAME, batch => importFavorites(batch, { keepExisting: true }));
    } catch (error) {
      logger.warn('[ChatSearch] migration from version 1.0.0 failed:', error);
    }
    try {
      const storage = parentWin.localStorage ?? localStorage;
      if (!storage.getItem(PURGE_DELETED_PAYLOAD_FLAG)) {
        purgeDeletedFavoritePayloadsDB()
          .then(result => {
            if (result?.payloadDeletes) {
              logger.info(`[ChatSearch] purged payload for ${result.payloadDeletes} deleted favorites.`);
            }
            storage.setItem(PURGE_DELETED_PAYLOAD_FLAG, '1');
          })
          .catch(error => {
            logger.warn('[ChatSearch] deleted payload purge failed:', error);
          });
      }
    } catch (error) {
      logger.warn('[ChatSearch] deleted payload purge skipped:', error);
    }
    // 初始化时不需要加载收藏，等用户切换到对应标签页时再加载
    state.favorites = [];

    injectStyle();
    buildUI();
    watchPanelTheme();
    attachHandlers();
    state.cleanupEntrypoints = installChatSearchEntrypoints(doc, () => openPanel(true));
    renderResults([], []);

    // Pull/push is triggered when the panel enters favorites/gallery, or when local changes happen.

    window.ChatSearchPortal = {
      open: openPanel,
      close: closePanel,
      toggle: () => togglePanel(),
      openFavorites: () => {
        switchMode('favorites');
        openPanel();
      },
      openGallery: () => {
        switchMode('gallery');
        openPanel();
      },
      version: '1.2.15',
    };
  }

  init().catch(error => {
    logger.error('[ChatSearch] initialization failed:', error);
  });
})();
