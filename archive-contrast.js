const MIN_CONTRAST = 4.5;
const SURFACES = ['#fff', '#000'];
const READER_SURFACE = '.th-modal-content, .th-fav-editor-content';
const NON_TEXT = 'script, style, template, svg, video, audio';

function luminance(rgb) {
  const channels = rgb.slice(0, 3).map(byte => {
    const value = byte / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function composite(ink, background) {
  const alpha = ink[3] / 255;
  return background.slice(0, 3).map((channel, index) => ink[index] * alpha + channel * (1 - alpha));
}

function isReadable(ink, background) {
  const text = luminance(composite(ink, background));
  const surface = luminance(background);
  return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05) >= MIN_CONTRAST;
}

function parentAcrossFrame(element) {
  return element.parentElement ?? element.ownerDocument.defaultView?.frameElement;
}

// A transparent archive can take its colors from a chat surface that is absent in the reader.
export function restoreArchiveContrast(root, fallbackBackground) {
  const owner = root.ownerDocument;
  const canvas = owner.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  const colors = new Map();
  const styles = new Map();

  function readColor(value) {
    if (!colors.has(value)) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'transparent';
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      colors.set(value, Array.from(context.getImageData(0, 0, 1, 1).data));
    }
    return colors.get(value);
  }

  function computed(element) {
    if (!styles.has(element)) styles.set(element, element.ownerDocument.defaultView.getComputedStyle(element));
    return styles.get(element);
  }

  function hasOwnBacking(style) {
    return style.backgroundImage !== 'none' || readColor(style.backgroundColor)[3] >= 128;
  }

  let background = readColor(fallbackBackground);
  for (let parent = parentAcrossFrame(root); parent; parent = parentAcrossFrame(parent)) {
    const style = computed(parent);
    if (parent.matches(READER_SURFACE)) {
      const color = readColor(style.backgroundColor);
      if (color[3]) background = color;
      break;
    }
    // Leave an authored solid surface or image in place.
    if (hasOwnBacking(style)) return;
  }
  if (!background[3]) background = readColor('#202025');

  const surfaces = SURFACES.map(readColor);
  const profiles = new Map();
  const walker = owner.createTreeWalker(root, owner.defaultView.NodeFilter.SHOW_TEXT);
  const range = owner.createRange();
  let text;
  while ((text = walker.nextNode())) {
    const element = text.parentElement;
    if (!text.data.trim() || !element || element.closest(NON_TEXT)) continue;
    const style = computed(element);
    if (style.visibility !== 'visible') continue;
    range.selectNodeContents(text);
    if (!range.getClientRects().length) continue;

    const ancestors = [];
    for (let parent = element; parent; parent = parent.parentElement) {
      const parentStyle = computed(parent);
      if (hasOwnBacking(parentStyle) || Number(parentStyle.opacity) === 0) break;
      ancestors.push(parent);
      if (parent === root) break;
    }
    if (ancestors.at(-1) !== root) continue;

    const ink = readColor(style.color);
    if (!ink[3]) continue;
    // Check a translucent author tint against the actual surface before replacing it.
    const surface = ancestors.toReversed().reduce((color, ancestor) =>
      composite(readColor(computed(ancestor).backgroundColor), color), background);
    const needsBacking = !isReadable(ink, surface);
    const readableOn = surfaces.map(surface => isReadable(ink, surface));
    for (const ancestor of ancestors) {
      const profile = profiles.get(ancestor) ?? { needsBacking: false, readableOn: [true, true] };
      profile.needsBacking ||= needsBacking;
      profile.readableOn = profile.readableOn.map((readable, index) => readable && readableOn[index]);
      profiles.set(ancestor, profile);
    }
  }

  const painted = new Set();
  for (const element of [root, ...root.querySelectorAll('*')]) {
    const profile = profiles.get(element);
    if (!profile?.needsBacking || computed(element).display === 'contents') continue;
    const surface = profile.readableOn.indexOf(true);
    if (surface < 0 || [...painted].some(ancestor => ancestor.contains(element))) continue;
    element.style.setProperty('background-color', SURFACES[surface], 'important');
    painted.add(element);
  }
}
