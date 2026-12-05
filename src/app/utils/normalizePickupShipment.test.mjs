import assert from "node:assert/strict";
import test from "node:test";
import { normalizePickupShipment } from "./normalizePickupShipment.ts";

test("reloading a new pickup never completes it before the server confirms collection", () => {
  for (const status of ["preparing", "outbound", "delivered"]) {
    const shipment = { id: "pickup", shipMethod: "pickup", packingWorkflowVersion: 1, status, packingVideos: ["/uploads/fish.mp4"] };
    const persisted = JSON.parse(JSON.stringify(shipment));
    assert.equal(normalizePickupShipment(persisted).status, status);
    assert.deepEqual(normalizePickupShipment(persisted).packingVideos, shipment.packingVideos);
  }
});
test("legacy pickup compatibility and express status are preserved", () => {
  assert.deepEqual(normalizePickupShipment({ shipMethod: "pickup", status: "shipped", actualShippingFee: 7 }), { shipMethod: "pickup", status: "delivered", actualShippingFee: 0 });
  const express = { shipMethod: "express", status: "outbound", actualShippingFee: 30 };
  assert.equal(normalizePickupShipment(express), express);
});
