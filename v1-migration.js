const format = 'tavern-chat-clips';

function text(value) {
  return typeof value === 'string' ? value : '';
}

function escapeText(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r\n?|\n/g, '<br>');
}

function favoriteUuid(id) {
  const original = id.startsWith('legacy:') ? id.slice('legacy:'.length) : '';
  return original || `${format}-v1:${id}`;
}

function convertClip(clip) {
  if (!clip || !text(clip.id)) return null;

  const message = text(clip.text);
  const images = (Array.isArray(clip.images) ? clip.images : [])
    .filter(src => typeof src === 'string' && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z0-9+/]+={0,2}$/i.test(src))
    .map(src => ({ originalSrc: src, thumbnail: src }));
  if (!message && !images.length) return null;

  const messageId = Number.isInteger(clip.floor) && clip.floor >= 0 ? clip.floor : null;
  const imageMarkup = images.map(({ thumbnail }) => `<img src="${thumbnail}" alt="消息图片">`).join('');
  return {
    uuid: favoriteUuid(clip.id),
    messageId,
    chatId: text(clip.chatId) || 'unknown',
    characterId: 'unknown',
    characterAvatar: text(clip.characterAvatar) || 'unknown',
    groupId: text(clip.groupId) || null,
    chatName: text(clip.chatLabel),
    charName: text(clip.author) || '未知',
    role: text(clip.role),
    title: text(clip.title) || (messageId !== null ? `消息 #${messageId}` : '收藏'),
    subtitle: text(clip.note),
    message,
    messageHtml: escapeText(message) + (imageMarkup ? `<div class="mes_img_container">${imageMarkup}</div>` : ''),
    images,
    previewText: message.slice(0, 500),
    ...(text(clip.sourceText) && clip.sourceText !== message ? { originalMessage: clip.sourceText } : {}),
    createdAt: clip.createdAt,
    updatedAt: clip.updatedAt,
    deletedAt: null,
  };
}

export function convertV1Backup(data) {
  if (data?.format !== format || data.version !== 1 || !Array.isArray(data.clips)) return null;
  return data.clips.map(convertClip).filter(Boolean);
}

function readRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function migrateV1Favorites(targetDatabase, favoritesStore, importBatch, indexedDB = globalThis.indexedDB) {
  if (!indexedDB) return;

  const request = indexedDB.open(format);
  let missing = false;
  request.onupgradeneeded = () => {
    missing = true;
    request.transaction.abort();
  };

  let database;
  try {
    database = await readRequest(request);
  } catch (error) {
    if (missing) return;
    throw error;
  }

  try {
    if (!database.objectStoreNames.contains('clips')) return;
    const sourceStore = () => database.transaction('clips', 'readonly').objectStore('clips');
    const ids = (await readRequest(sourceStore().getAllKeys())).filter(id => typeof id === 'string' && id.length);
    // The v1 primary key is clip.id. Check the UUID index before cloning text and images.
    const batchSize = 32;
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      const index = targetDatabase.transaction(favoritesStore).objectStore(favoritesStore).index('uuid');
      const existing = await Promise.all(batch.map(id => readRequest(index.getKey(favoriteUuid(id)))));
      const missingIds = batch.filter((id, i) => existing[i] === undefined);
      if (!missingIds.length) continue;

      const clips = sourceStore();
      const records = await Promise.all(missingIds.map(id => readRequest(clips.get(id))));
      await importBatch(records.map(convertClip).filter(Boolean));
    }
  } finally {
    database.close();
  }
}
