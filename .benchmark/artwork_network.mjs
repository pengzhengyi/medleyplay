/** Records completed image-response transfer counts across separate measurement windows. */
export function captureImages(cdp) {
  let active = false;
  let images = [];
  const byId = new Map();
  cdp.on("Network.requestWillBeSent", (event) => {
    if (!active || !event.request.url.includes("/api/covers/")) return;
    const redirected = byId.get(event.requestId);
    if (event.redirectResponse && redirected) {
      Object.assign(redirected, {
        status: event.redirectResponse.status,
        bytes: event.redirectResponse.encodedDataLength,
        redirect: true,
        cacheControl: event.redirectResponse.headers["cache-control"],
      });
    }
    const image = {
      url: event.request.url,
      start: event.timestamp,
      bodyBytes: 0,
    };
    images.push(image);
    byId.set(event.requestId, image);
  });
  cdp.on("Network.requestServedFromCache", (event) => {
    const image = byId.get(event.requestId);
    if (image) image.cached = true;
  });
  cdp.on("Network.responseReceived", (event) => {
    const image = byId.get(event.requestId);
    if (image)
      Object.assign(image, {
        status: event.response.status,
        cached:
          image.cached ||
          event.response.fromDiskCache ||
          event.response.fromPrefetchCache ||
          event.response.fromServiceWorker,
        cacheControl: event.response.headers["cache-control"],
      });
  });
  cdp.on("Network.dataReceived", (event) => {
    const image = byId.get(event.requestId);
    if (image) image.bodyBytes += event.encodedDataLength;
  });
  cdp.on("Network.loadingFinished", (event) => {
    const image = byId.get(event.requestId);
    if (image)
      Object.assign(image, {
        end: event.timestamp,
        bytes: event.encodedDataLength,
        cached: image.cached || event.encodedDataLength === 0,
      });
  });
  cdp.on("Network.loadingFailed", (event) => {
    const image = byId.get(event.requestId);
    if (image) image.failure = event.errorText;
  });
  return {
    start() {
      images = [];
      byId.clear();
      active = true;
    },
    stop() {
      active = false;
      return images;
    },
  };
}
