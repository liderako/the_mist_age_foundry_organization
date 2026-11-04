import { HQ_TYPE, ORG_TYPE, RESOURCES } from "./constants.js";
import { worldDay } from "./time.js";

/** The headquarters a city belongs to, or null for a city on its own. */
export function getHeadquarters(city) {
	const uuid = city?.system?.headquarters;
	const hq = uuid ? fromUuidSync(uuid, { strict: false }) : null;
	return hq?.type === HQ_TYPE ? hq : null;
}

/** The cities of a headquarters, in name order. */
export function getCities(hq) {
	return game.actors
		.filter(actor => actor.type === ORG_TYPE && actor.system.headquarters === hq.uuid)
		.sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
}

/** The day a headquarters has counted up to; caravans are timed by it. */
export function networkDay(hq) {
	return hq.system.day ?? worldDay();
}

/** Key that matches groups of the same name across cities: case and surrounding spaces are ignored. */
export function groupKey(name) {
	return name.trim().toLowerCase();
}

/** Groups of the whole network of a city by key, with the spelling and work flag of their first city; or just its own. */
export function networkGroups(city) {
	const hq = getHeadquarters(city);
	const cities = hq ? [city, ...getCities(hq).filter(other => other !== city)] : [city];
	const groups = new Map();
	for (const group of cities.flatMap(entry => entry.system.groups)) {
		if (!groups.has(groupKey(group.name))) {
			groups.set(groupKey(group.name), { name: group.name, canWork: group.canWork });
		}
	}
	return groups;
}

/**
 * The id of a city's group of this name, adding the group with nobody in it when the city has none yet. Works on the
 * city's plain data.
 */
export function ensureGroup(data, name, canWork = true) {
	const existing = data.groups.find(group => groupKey(group.name) === groupKey(name));
	if (existing) {
		return existing.id;
	}
	const id = foundry.utils.randomID();
	data.groups.push({ id, name, count: 0, canWork });
	return id;
}

/**
 * The values the day rules use for a base, after active effects: its prepared upkeep, capacities and multipliers, with
 * the multipliers of its headquarters on top.
 */
export function getRules(city) {
	const own = city.system;
	const network = getHeadquarters(city)?.system.modifiers;
	return {
		upkeep: own.upkeep * own.modifiers.upkeep * (network?.upkeep ?? 1),
		max: Object.fromEntries(RESOURCES.map(key => [key, own.resources[key].max])),
		peopleCapacity: own.peopleCapacity,
		yield: Object.fromEntries([...RESOURCES, "people"].map(key => [key, own.modifiers.yield[key] * (network?.yield[key] ?? 1)]))
	};
}
