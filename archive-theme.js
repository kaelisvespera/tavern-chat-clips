export const READER_PROSE = '[data-th-reader-prose]';
const FROZEN = '[data-th-frozen-appearance]';
const AUTHORED = 'data-th-archive-authored';
const CLASSIFIED = 'data-th-archive-classified';
const NORMAL_TAGS = new Set('a b blockquote br del em h1 h2 h3 h4 h5 h6 i li mark ol p q s small span strong sub sup u ul'.split(' '));
const NORMAL_ATTRIBUTES = new Set(['href', 'target', 'rel', 'title', 'start', 'reversed', 'value', 'cite']);
const BODY = '--SmartThemeBodyColor';
const QUOTE = '--SmartThemeQuoteColor';
const EMPHASIS = '--SmartThemeEmColor';
const UNDERLINE = '--SmartThemeUnderlineColor';
const FONT = '--mainFontFamily';

function isProse(element, frozen) {
  if (element.hasAttribute(AUTHORED)) return false;
  if (element.className === 'th-fav-edited-text') return true;
  if (!NORMAL_TAGS.has(element.localName)) return false;
  return element.getAttributeNames().every(name => NORMAL_ATTRIBUTES.has(name)
    || (frozen && (name === 'style' || name === 'data-th-frozen-pseudo')));
}

export function markArchiveFormatting(source, snapshot) {
  snapshot.setAttribute(CLASSIFIED, '');
  function mark(parent, copy) {
    const children = Array.from(parent.children);
    for (const [index, child] of children.entries()) {
      const clone = copy.children[index];
      if (!isProse(child, false)) clone.setAttribute(AUTHORED, '');
      else mark(child, clone);
    }
  }
  mark(source, snapshot);
}

function toneFor(element, parentTone) {
  if (element.localName === 'q') return QUOTE;
  if (element.localName === 'u' || element.localName === 'a') return UNDERLINE;
  if ((element.localName === 'em' || element.localName === 'i') && parentTone !== QUOTE) return EMPHASIS;
  return parentTone;
}

export function applyArchiveProseTheme(container) {
  const owner = container.ownerDocument;
  const prose = [];
  const protectedElements = [];

  function collect(root, tone, frozen, classified, inheritedChanges = false) {
    for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === 3) {
        if (node.data.trim() && !inheritedChanges) prose.push({ node, tone });
        continue;
      }
      if (node.nodeType !== 1) continue;
      if (node.matches(FROZEN)) {
        collect(node, BODY, true, node.hasAttribute(CLASSIFIED));
      } else if (isProse(node, frozen) && (classified || !frozen || !hasCardPaint(node))) {
        const textTone = toneFor(node, tone);
        prose.push({ node, tone: textTone });
        collect(node, textTone, frozen, classified, true);
      } else if (frozen) {
        // A custom branch may have inherited its palette or typeface from the captured chat.
        const computed = inheritedChanges ? owner.defaultView.getComputedStyle(node) : null;
        protectedElements.push({ node, color: computed?.color, font: computed?.fontFamily });
      }
    }
  }

  function hasCardPaint(node) {
    const { backgroundColor, backgroundImage, borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle } = node.style;
    return (backgroundColor && !['transparent', 'rgba(0, 0, 0, 0)'].includes(backgroundColor))
      || (backgroundImage && backgroundImage !== 'none')
      || [borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle].some(style => style && style !== 'none');
  }

  collect(container, BODY, false, false);
  for (const { node, color, font } of protectedElements) {
    if (!node.style) continue;
    node.style.setProperty('--th-reading-scale', '1');
    if (color) node.style.setProperty('color', color, 'important');
    if (font) node.style.setProperty('font-family', font, 'important');
  }

  for (const { node, tone } of prose) {
    let element = node;
    if (node.nodeType === 3) {
      element = owner.createElement('span');
      node.replaceWith(element);
      element.append(node);
    }
    element.setAttribute('data-th-reader-prose', '');
    const color = 'var(' + tone + ', inherit)';
    element.style.setProperty('color', tone === BODY ? 'var(--th-archive-foreground, ' + color + ')' : color, 'important');
    element.style.setProperty('font-family', 'var(' + FONT + ', inherit)', 'important');
  }
}

const ARCHIVE_THEME_TOKENS = [
  BODY, QUOTE, EMPHASIS, UNDERLINE, FONT,
  '--SmartThemeBlurTintColor', '--SmartThemeChatTintColor', '--SmartThemeBorderColor', '--SmartThemeShadowColor',
  '--SmartThemeUserMesBlurTintColor', '--SmartThemeBotMesBlurTintColor', '--SmartThemeBlurStrength',
];

export const LEGACY_PROSE_STYLE = `
  :where(.mes_text q) { color: var(--SmartThemeQuoteColor, inherit); }
  :where(.mes_text em, .mes_text i) { color: var(--SmartThemeEmColor, inherit); }
  :where(.mes_text q em, .mes_text q i) { color: inherit; }
  :where(.mes_text a, .mes_text u) { color: var(--SmartThemeUnderlineColor, inherit); }
  :where(.mes_text pre) { max-inline-size: 100%; overflow-x: auto; }
`;

export const ARCHIVE_FRAME_THEME_STYLE = `
  :where(html) {
    color-scheme: var(--th-archive-color-scheme, normal);
    color: var(--th-archive-foreground, var(--SmartThemeBodyColor, inherit));
    font-family: var(--th-archive-font-family, var(--mainFontFamily, inherit));
    font-size: var(--th-archive-font-size, var(--mainFontSize, medium));
  }
`;

export function syncArchiveFrameTheme(frame, hostStyle, chatStyle) {
  const rule = frame.contentDocument?.head.querySelector('style[data-th-archive-theme]')?.sheet?.cssRules[0];
  if (!rule) return;
  const { style } = rule;
  for (const name of ARCHIVE_THEME_TOKENS) style.setProperty(name, hostStyle.getPropertyValue(name).trim());
  style.setProperty('--mainFontSize', hostStyle.fontSize);
  style.setProperty('--th-archive-foreground', chatStyle?.color ?? '');
  style.setProperty('--th-archive-font-family', chatStyle?.fontFamily ?? '');
  style.setProperty('--th-archive-font-size', chatStyle?.fontSize ?? '');
  style.setProperty('--th-archive-color-scheme', (chatStyle ?? hostStyle).colorScheme);
}

export function opaqueThemeColor(owner, cssColor) {
  const canvas = owner.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) return cssColor;
  context.fillStyle = '#12131b';
  context.fillStyle = cssColor;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  return alpha ? 'rgb(' + red + ', ' + green + ', ' + blue + ')' : '#12131b';
}
