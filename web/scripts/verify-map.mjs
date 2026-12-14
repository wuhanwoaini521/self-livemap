import assert from "node:assert/strict";
import { buildMapScene } from "../src/mapScene.ts";

const location = id => ({ id, label: id, lng: null, lat: null });
const evidence = ["home-a", "home-b"].flatMap(homeId => ["commute", "park"].map(category => ({
  id: `${homeId}-${category}`, homeId, category, origin: location(homeId), destination: location(category), durationSec: null,
})));
const comparison = { evidence, homes: ["home-a", "home-b"].map(homeId => ({ homeId })) };
const requirements = [{ category: "commute" }, { category: "park" }];
const selection = { category: "commute", home: "all", routesVisible: true, rangeVisible: true, radiusM: 1000, selectedRouteId: "home-a-commute" };
const scene = buildMapScene(comparison, selection, requirements);
assert.equal(scene.markers.length, 3, "shared destination must be deduplicated");
assert.equal(scene.routes.length, 2);
assert.equal(scene.selectedRoute.id, "home-a-commute");
assert.equal(scene.ranges.length, 2);
assert.ok(scene.routes.every(route => route.path === null), "missing geometry must not be invented");
assert.ok(scene.markers.every(marker => marker.location.lng === null));
const filtered = buildMapScene(comparison, { ...selection, home: "home-b", category: "park", routesVisible: false, rangeVisible: false }, requirements);
assert.equal(filtered.routes.length, 0);
assert.equal(filtered.ranges.length, 0);
assert.equal(filtered.routeOptions.length, 1, "hiding routes must preserve evidence selection");
assert.equal(filtered.routeOptions[0].id, "home-b-park");
assert.equal(filtered.selectedRoute, null, "selection outside current scene cannot stay highlighted");
assert.equal(buildMapScene(null, selection, requirements).markers.length, 0);
console.log("Map scene checks passed.");
