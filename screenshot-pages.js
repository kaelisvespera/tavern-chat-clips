const INVALID_XML_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu;

export async function preparePagedScreenshot(lib, content, {
  width, height, scale, backgroundColor, onCreateForeignObjectSvg,
}) {
  const ownerDocument = content.ownerDocument;
  const svg = await lib.domToForeignObjectSvg(content, {
    width, height, scale, backgroundColor, onCreateForeignObjectSvg,
    onCloneNode(clone) {
      clone.style.setProperty('height', `${height}px`, 'important');
    },
  });
  // Keep the full-size SVG viewport for layout and clip only the outer image.
  const xml = new XMLSerializer().serializeToString(svg).replace(INVALID_XML_CHARACTERS, '');
  const encodedContent = encodeURIComponent(xml);
  const encodedEnd = encodeURIComponent('</svg>');

  return async page => {
    const viewport = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${page.height}" viewBox="0 ${page.top} ${width} ${page.height}">`;
    // A Blob URL containing SVG foreignObject can taint the canvas.
    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(viewport)}${encodedContent}${encodedEnd}`;
    const image = await lib.loadMedia(src, { ownerDocument, timeout: 30000 });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Unable to load screenshot page SVG');

    const canvas = ownerDocument.createElement('canvas');
    canvas.width = Math.floor(width * scale);
    canvas.height = Math.floor(page.height * scale);
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Unable to create screenshot page canvas');
      if (backgroundColor) {
        context.fillStyle = backgroundColor;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Unable to encode screenshot page PNG');
      return blob;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  };
}
