import { HQ_TYPE, ORG_TYPE, RESOURCES } from "./constants.js";
import { dailyFlow, round } from "./logic.js";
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

/**
 * Supply routes of a city's headquarters as daily flows for dailyFlow: what each active route takes from the city or
 * brings to it, spread over its interval. Reserves are left out, so this is what the route carries when there is enough.
 */
export function routeFlows(city) {
	const hq = getHeadquarters(city);
	if (!hq) {
		return [];
	}
	const cityName = uuid => fromUuidSync(uuid, { strict: false })?.name ?? "?";
	const flows = [];
	for (const route of hq.system.routes) {
		const sign = route.from === city.uuid ? -1 : route.to === city.uuid ? 1 : 0;
		if (!route.active || !sign) {
			continue;
		}
		const amounts = Object.fromEntries(RESOURCES.map(key => [key, sign * route.resources[key].amount / route.interval]));
		amounts.people = sign * route.groups.reduce((total, group) => total + group.count, 0) / route.interval;
		flows.push({ name: sign < 0 ? `→ ${cityName(route.to)}` : `← ${cityName(route.from)}`, amounts });
	}
	return flows;
}

/** A city's average gains and spending per day, with its effects, projects, food and supply routes. */
export function cityFlow(city, rules = getRules(city)) {
	return dailyFlow(city.system, rules, routeFlows(city));
}

function signed(amount) {
	return amount > 0 ? `+${amount}` : `${amount}`;
}

function escape(text) {
	return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * How a flow entry shows on the sheets: "+0.65" gained and "−0.6" spent a day, the change, and a tooltip with each source.
 * Null when nothing comes in or goes out.
 */
export function flowView(entry) {
	if (!entry.sources.length) {
		return null;
	}
	const name = source => source === "upkeep" ? game.i18n.localize("MIST_ORG.Overview.Upkeep") : source;
	const lines = [...entry.sources].sort((a, b) => b.amount - a.amount)
		.map(source => `${escape(name(source.name))}: <strong>${signed(source.amount)}</strong>`);
	return {
		gain: entry.gain,
		spend: entry.spend,
		net: signed(entry.net),
		negative: entry.net < 0,
		tooltip: `<p><strong>${game.i18n.localize("MIST_ORG.Flow.Title")}: ${signed(entry.net)}</strong></p><p>${lines.join("<br>")}</p>`
	};
}

/** The flows of several cities as one, for the network's totals: each city is a source with its daily change. */
export function mergeFlows(cities) {
	const sources = cities.filter(({ entry }) => entry.sources.length).map(({ name, entry }) => ({ name, amount: entry.net }));
	const gain = round(cities.reduce((total, { entry }) => total + entry.gain, 0));
	const spend = round(cities.reduce((total, { entry }) => total + entry.spend, 0));
	return { gain, spend, net: round(gain - spend), sources };
}
