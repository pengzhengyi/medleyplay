import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { captureImages } from "./artwork_network.mjs";

function begin(cdp, id, query, redirectResponse) {
  cdp.emit("Network.requestWillBeSent", {
    requestId: id,
    timestamp: 1,
    request: { url: `http://fixture/api/covers/cover?${query}` },
    redirectResponse,
  });
}

test("image bodies are counted once despite earlier completed responses", () => {
  const cdp = new EventEmitter();
  const capture = captureImages(cdp);
  capture.start();
  for (let index = 0; index < 8; index++) {
    cdp.emit("Network.loadingFinished", {
      requestId: `other-${index}`,
      encodedDataLength: 50,
    });
  }
  begin(cdp, "image", "size=medium");
  cdp.emit("Network.responseReceived", {
    requestId: "image",
    response: { status: 200, headers: {} },
  });
  cdp.emit("Network.dataReceived", {
    requestId: "image",
    dataLength: 70,
    encodedDataLength: 20,
  });
  cdp.emit("Network.loadingFinished", {
    requestId: "image",
    timestamp: 2,
    encodedDataLength: 30,
  });
  const [image] = capture.stop();

  assert.equal(image.bodyBytes, 20);
  assert.equal(image.bytes, 30);
  assert.equal(cdp.listenerCount("Network.dataReceived"), 1);
});

test("a pending compact redirect does not count cached medium bytes as transferred", () => {
  const cdp = new EventEmitter();
  const capture = captureImages(cdp);
  capture.start();
  begin(cdp, "image", "size=compact");
  begin(cdp, "image", "size=medium", {
    status: 307,
    encodedDataLength: 5,
    headers: { "cache-control": "no-store" },
  });
  cdp.emit("Network.requestServedFromCache", { requestId: "image" });
  cdp.emit("Network.responseReceived", {
    requestId: "image",
    response: { status: 200, headers: {} },
  });
  cdp.emit("Network.dataReceived", {
    requestId: "image",
    dataLength: 100,
    encodedDataLength: 0,
  });
  cdp.emit("Network.loadingFinished", {
    requestId: "image",
    timestamp: 2,
    encodedDataLength: 0,
  });
  const [redirect, medium] = capture.stop();

  assert.equal(redirect.bytes, 5);
  assert.equal(redirect.cacheControl, "no-store");
  assert.equal(medium.cached, true);
  assert.equal(medium.bodyBytes, 0);
});

test("new windows keep their own records without adding listeners", () => {
  const cdp = new EventEmitter();
  const capture = captureImages(cdp);
  capture.start();
  begin(cdp, "first", "size=medium");
  const first = capture.stop();
  begin(cdp, "ignored", "size=small");
  capture.start();
  begin(cdp, "second", "size=compact");
  const second = capture.stop();

  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.notEqual(first[0].url, second[0].url);
  assert.equal(cdp.listenerCount("Network.dataReceived"), 1);
});
