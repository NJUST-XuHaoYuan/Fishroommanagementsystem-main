/** Client guidance only; the server verifies the uploaded media and current shipment. */
export function distinctPackingMedia(value) {
  return [...new Set((Array.isArray(value) ? value : []).filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()))];
}

export function packingMedia(shipment) {
  return { photos: distinctPackingMedia(shipment?.packingProof), videos: distinctPackingMedia(shipment?.packingVideos) };
}

export function packingReady(shipment, media = packingMedia(shipment)) {
  return shipment?.shipMethod === 'pickup'
    ? distinctPackingMedia(media.videos).length >= 1
    : distinctPackingMedia(media.photos).length >= 2;
}

export function samePackingMedia(a, b) {
  return JSON.stringify(a.photos) === JSON.stringify(b.photos) && JSON.stringify(a.videos) === JSON.stringify(b.videos);
}

export function packingProgress(shipment, media = packingMedia(shipment)) {
  return shipment?.shipMethod === 'pickup'
    ? `${distinctPackingMedia(media.videos).length} 段视频 · 至少 1 段`
    : `${distinctPackingMedia(media.photos).length} 张照片 · 至少 2 张`;
}
