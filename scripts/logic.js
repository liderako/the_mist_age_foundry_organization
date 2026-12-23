import { RESOURCES } from "./constants.js";

// Pure rules of an organization, working on its plain system data, so they run the same in the sheet, in the daily
// tick and in tests.

export function round(value, digits = 3) {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

function sum(values) {
	return values.reduce((total, value) => total + value, 0);
}

/**
 * The values the day rules use, after active effects: supplies one person eats, capacities, and how much projects bring
 * of each resource and of people. Without rules, a base's stored values are used, with every multiplier at 1.
 */
export function defaultRules(data) {
	return {
		upkeep: data.upkeep * (data.modifiers?.upkeep ?? 1),
		max: Object.fromEntries(RESOURCES.map(key => [key, data.resources[key].max])),
		peopleCapacity: data.peopleCapacity,
		yield: Object.fromEntries([...RESOURCES, "people"].map(key => [key, data.modifiers?.yield?.[key] ?? 1]))
	};
}

/** Workers named for a project: counts from groups plus one per NPC. */
export function assignedCount(project) {
	return sum(project.assigned.groups.map(group => group.count)) + project.assigned.npcs.length;
}

/**
 * Head counts of an organization. An active project occupies its required workers or, if more are named, everyone named;
 * required workers nobody was named for still count as busy. Paused and finished projects occupy no one.
 */
export function getPopulation(data, { except = null, upkeep = data.upkeep } = {}) {
	const busyGroups = {};
	const busyNpcs = {};
	let working = 0;
	for (const project of data.projects) {
		if (project.status !== "active" || project.id === except) {
			continue;
		}
		for (const { id, count } of project.assigned.groups) {
			busyGroups[id] = (busyGroups[id] ?? 0) + count;
		}
		for (const id of project.assigned.npcs) {
			busyNpcs[id] = project.id;
		}
		working += Math.max(project.workers, assignedCount(project));
	}
	const total = sum(data.groups.map(group => group.count)) + data.npcs.length;
	const canWork = sum(data.groups.filter(group => group.canWork).map(group => group.count)) + data.npcs.filter(npc => npc.canWork).length;
	return {
		total,
		canWork,
		working,
		free: canWork - working,
		busyGroups,
		busyNpcs,
		upkeep: round(total * upkeep, 2)
	};
}

/**
 * What a project costs to start with these people: its cost as it is, or for every "costPer" of them. Without people
 * given, those already assigned count.
 */
export function projectCost(project, assigned = project.assigned) {
	const share = project.costPer > 0 ? assignedCount({ assigned }) / project.costPer : 1;
	return Object.fromEntries(RESOURCES.map(key => [key, round(project.cost[key] * share)]));
}

/** What a project costs for one day of work: its daily cost as it is, or for every "dailyCostPer" people on it. */
export function projectDailyCost(project) {
	const share = project.dailyCostPer > 0 ? assignedCount(project) / project.dailyCostPer : 1;
	return Object.fromEntries(RESOURCES.map(key => [key, round((project.dailyCost?.[key] ?? 0) * share)]));
}

/** Resources a project lacks to start: {materials: 1.5} when 1.5 more materials are needed. */
export function getShortfalls(data, project, assigned = project.assigned) {
	const shortfalls = {};
	const cost = projectCost(project, assigned);
	for (const key of RESOURCES) {
		const missing = round(cost[key] - data.resources[key].value);
		if (cost[key] > 0 && missing > 0) {
			shortfalls[key] = missing;
		}
	}
	return shortfalls;
}

/** Pays a project's cost and makes it active with the given workers. */
export function startProject(data, projectId, assigned) {
	const project = data.projects.find(entry => entry.id === projectId);
	const cost = projectCost(project, assigned);
	for (const key of RESOURCES) {
		data.resources[key].value = round(data.resources[key].value - cost[key]);
	}
	project.status = "active";
	project.progress = 0;
	project.assigned = assigned;
	return data;
}

function rollAmount(reward, random) {
	if (reward.mode !== "range") {
		return reward.amount;
	}
	const low = Math.min(reward.min, reward.max);
	const high = Math.max(reward.min, reward.max);
	if (reward.whole) {
		const from = Math.round(low);
		return from + Math.floor(random() * (Math.round(high) - from + 1));
	}
	return round(low + random() * (high - low));
}

function addGain(report, projectId, target, amount) {
	const yields = report.yields[projectId] ??= {};
	yields[target] = round((yields[target] ?? 0) + amount);
	report.gains[target] = round((report.gains[target] ?? 0) + amount);
}

/** Takes a project's cost for the day; like food, a stockpile may go below zero. */
function payDailyCost(data, project, report) {
	for (const [key, amount] of Object.entries(projectDailyCost(project))) {
		if (amount > 0) {
			data.resources[key].value = round(data.resources[key].value - amount);
			addGain(report, project.id, key, -amount);
		}
	}
}

/** How many times a reward is given: once, or once for every "per" people working on the project. */
export function peopleShare(project, reward) {
	return reward.per > 0 ? assignedCount(project) / reward.per : 1;
}

/**
 * Adds a reward to a resource or, for "group:<id>", to that group of people. A resource may grow past its capacity: the
 * sheets show it over the limit in red; people stop at the capacity. The yield multiplier of the resource, or of people,
 * scales it first.
 */
function addToTarget(data, target, base, report, projectId, rules, state = { freed: 0 }) {
	if (RESOURCES.includes(target)) {
		const resource = data.resources[target];
		const amount = round(base * rules.yield[target]);
		resource.value = round(resource.value + amount);
		addGain(report, projectId, target, amount);
		return;
	}
	const group = target.startsWith("group:") && data.groups.find(entry => entry.id === target.slice(6));
	if (!group) {
		return;
	}
	const amount = Math.round(base * rules.yield.people);
	let added = amount;
	if (added > 0 && rules.peopleCapacity !== null) {
		// Places the same project just freed are always there: smugglers retrained as fighters keep the head count.
		const room = Math.max(rules.peopleCapacity - getPopulation(data).total, state.freed);
		added = Math.max(0, Math.min(added, room));
		state.freed = Math.max(0, state.freed - added);
	}
	const before = group.count;
	group.count = Math.max(0, group.count + added);
	if (added < 0) {
		added = group.count - before;
		state.freed -= added;
	}
	addGain(report, projectId, target, added);
	if (added < amount) {
		report.lost.people = (report.lost.people ?? 0) + amount - added;
	}
}

/** A feature's description from plain text: each line a paragraph. */
export function textToHtml(text) {
	const escape = line => line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => `<p>${escape(line)}</p>`).join("");
}

/**
 * The features a completed project leaves, for the caller to add as feature items: to its own base or to the
 * headquarters. Each keeps the project's name as its source.
 */
function grantFeatures(project, report) {
	for (const grant of project.grants ?? []) {
		const entry = { grant, source: project.name };
		if (grant.target === "headquarters") {
			report.hqFeatures.push(entry);
		} else {
			report.features.push(entry);
		}
	}
}

function grantRewards(data, project, random, report, rules) {
	const rolled = [];
	for (const reward of project.rewards) {
		if (reward.chance <= 0 || (reward.chance < 1 && random() > reward.chance)) {
			continue;
		}
		const amount = round(rollAmount(reward, random) * peopleShare(project, reward));
		if (amount) {
			rolled.push({ target: reward.target, amount });
		}
	}
	// What a project takes comes first, so a group it turns into another (−10 smugglers, +10 fighters) fits even at the
	// capacity.
	rolled.sort((a, b) => Number(a.amount > 0) - Number(b.amount > 0));
	const state = { freed: 0 };
	for (const { target, amount } of rolled) {
		addToTarget(data, target, amount, report, project.id, rules, state);
	}
}

/**
 * Lets days pass for an organization. Each day every active project pays its daily cost and advances by a day; when it
 * has worked its days it gives its rewards, then starts over if it repeats or is completed, freeing its workers and
 * unlocking the projects it opens. At the end of each day everyone eats the upkeep in supplies. Returns new
 * data and a report of what happened. The rules give the values after active effects (see defaultRules).
 */
export function advanceDays(source, days, random = Math.random, rules = defaultRules(source)) {
	const data = structuredClone(source);
	const report = emptyReport(days);
	for (let day = 0; day < days; day++) {
		for (const project of data.projects) {
			if (project.status !== "active") {
				continue;
			}
			payDailyCost(data, project, report);
			project.progress += 1;
			if (project.progress < Math.max(project.days, 1)) {
				continue;
			}
			grantRewards(data, project, random, report, rules);
			if (project.repeat) {
				project.progress = 0;
				continue;
			}
			project.status = "completed";
			report.completed.push(project.id);
			grantFeatures(project, report);
			for (const id of project.unlocks) {
				const unlocked = data.projects.find(entry => entry.id === id);
				if (unlocked?.status === "locked") {
					unlocked.status = "available";
					report.unlocked.push(id);
				}
			}
		}
		const eaten = getPopulation(data, { upkeep: rules.upkeep }).upkeep;
		data.resources.supplies.value = round(data.resources.supplies.value - eaten);
		report.eaten = round(report.eaten + eaten, 2);
	}
	return { data, report };
}

export function emptyReport(days = 0) {
	return { days, gains: {}, lost: {}, yields: {}, eaten: 0, completed: [], unlocked: [], features: [], hqFeatures: [] };
}

function addAmounts(target, source) {
	for (const [key, amount] of Object.entries(source)) {
		target[key] = round((target[key] ?? 0) + amount);
	}
}

/** Adds the report of later days to an earlier one. */
export function mergeReport(target, source) {
	target.days += source.days;
	addAmounts(target.gains, source.gains);
	addAmounts(target.lost, source.lost);
	for (const [id, yields] of Object.entries(source.yields)) {
		addAmounts(target.yields[id] ??= {}, yields);
	}
	target.eaten = round(target.eaten + source.eaten, 2);
	target.completed.push(...source.completed);
	target.unlocked.push(...source.unlocked);
	target.features.push(...source.features);
	target.hqFeatures.push(...source.hqFeatures);
	return target;
}

/** The amount a reward gives on average: its amount, or the middle of its range, times its chance. */
function averageAmount(reward) {
	if (reward.chance <= 0) {
		return 0;
	}
	if (reward.mode !== "range") {
		return reward.amount * reward.chance;
	}
	const low = reward.whole ? Math.round(Math.min(reward.min, reward.max)) : Math.min(reward.min, reward.max);
	const high = reward.whole ? Math.round(Math.max(reward.min, reward.max)) : Math.max(reward.min, reward.max);
	return (low + high) / 2 * reward.chance;
}

/**
 * What a base gains and spends in a day, on average, of each resource and of people: active projects' rewards spread over
 * their days (a 10-day project giving 10 counts 1 a day), their daily costs, the food everyone
 * eats, and any other flows given, such as supply routes ({name, amounts: {supplies: -0.5}} per day). Each entry lists its sources by name.
 */
export function dailyFlow(data, rules = defaultRules(data), others = []) {
	const flow = Object.fromEntries([...RESOURCES, "people"].map(key => [key, { gain: 0, spend: 0, net: 0, sources: [] }]));
	const add = (key, name, amount) => {
		if (!flow[key] || !amount) {
			return;
		}
		const entry = flow[key];
		const source = entry.sources.find(item => item.name === name);
		if (source) {
			source.amount += amount;
		} else {
			entry.sources.push({ name, amount });
		}
	};
	for (const project of data.projects) {
		if (project.status !== "active") {
			continue;
		}
		for (const [key, amount] of Object.entries(projectDailyCost(project))) {
			add(key, project.name, -amount);
		}
		for (const reward of project.rewards) {
			const key = RESOURCES.includes(reward.target) ? reward.target : reward.target.startsWith("group:") ? "people" : null;
			if (!key) {
				continue;
			}
			const amount = averageAmount(reward) * peopleShare(project, reward) * rules.yield[key] / Math.max(project.days, 1);
			add(key, project.name, amount);
		}
	}
	add("supplies", "upkeep", -getPopulation(data, { upkeep: rules.upkeep }).upkeep);
	for (const { name, amounts } of others) {
		for (const [key, amount] of Object.entries(amounts)) {
			add(key, name, amount);
		}
	}
	for (const entry of Object.values(flow)) {
		// A project that turns one group into another (−10 smugglers, +10 fighters) changes nobody's count.
		entry.sources = entry.sources.map(source => ({ ...source, amount: round(source.amount) })).filter(source => source.amount);
		entry.gain = round(sum(entry.sources.filter(source => source.amount > 0).map(source => source.amount)));
		entry.spend = round(-sum(entry.sources.filter(source => source.amount < 0).map(source => source.amount)));
		entry.net = round(entry.gain - entry.spend);
	}
	return flow;
}

/**
 * Whole days the supplies last on an average day: food eaten against what projects and the other flows given (supply
 * routes) bring. Null when they do not shrink. With onlyFood, the projects and routes are left out.
 */
export function foodDays(data, rules = defaultRules(data), others = [], { onlyFood = false } = {}) {
	const loss = onlyFood ? getPopulation(data, { upkeep: rules.upkeep }).upkeep : -dailyFlow(data, rules, others).supplies.net;
	return loss > 0 ? Math.max(0, Math.floor(data.resources.supplies.value / loss)) : null;
}

/**
 * What needs the GM's attention in a city: few or no supplies (counting what projects and the other flows given bring),
 * more work than workers, more people than room.
 */
export function getAlerts(data, minFoodDays, rules = defaultRules(data), others = []) {
	const population = getPopulation(data, { upkeep: rules.upkeep });
	const days = foodDays(data, rules, others);
	const alerts = [];
	if (data.resources.supplies.value < 0) {
		alerts.push("starving");
	} else if (days !== null && days < minFoodDays) {
		alerts.push("food");
	}
	if (population.free < 0) {
		alerts.push("workers");
	}
	if (rules.peopleCapacity !== null && population.total > rules.peopleCapacity) {
		alerts.push("crowded");
	}
	return alerts;
}

/**
 * Loads a caravan in a city: takes the resources, the people of each group and the NPCs out of it. People busy on an
 * active project stay. Returns the cargo, with groups by name and NPCs whole, so another city can take them in.
 */
export function dispatchCaravan(data, { resources = {}, groups = [], npcs = [] }) {
	const population = getPopulation(data);
	const cargo = { resources: {}, groups: [], npcs: [] };
	for (const key of RESOURCES) {
		const amount = round(Math.max(0, Math.min(resources[key] ?? 0, data.resources[key].value)));
		cargo.resources[key] = amount;
		data.resources[key].value = round(data.resources[key].value - amount);
	}
	for (const { id, count } of groups) {
		const group = data.groups.find(entry => entry.id === id);
		const free = group ? group.count - (population.busyGroups[id] ?? 0) : 0;
		const taken = Math.max(0, Math.min(Math.round(count), free));
		if (taken > 0) {
			group.count -= taken;
			cargo.groups.push({ name: group.name, count: taken, canWork: group.canWork });
		}
	}
	for (const id of npcs) {
		const npc = data.npcs.find(entry => entry.id === id);
		if (npc && !population.busyNpcs[id]) {
			cargo.npcs.push(npc);
			data.npcs = data.npcs.filter(entry => entry.id !== id);
		}
	}
	return cargo;
}

/** Unloads a caravan in a city: all its resources, even past their capacity; people into the groups of the same name. */
export function deliverCaravan(data, cargo, newId, rules = defaultRules(data)) {
	const lost = {};
	for (const key of RESOURCES) {
		data.resources[key].value = round(data.resources[key].value + (cargo.resources[key] ?? 0));
	}
	for (const { name, count, canWork } of cargo.groups) {
		const group = data.groups.find(entry => entry.name.trim().toLowerCase() === name.trim().toLowerCase());
		if (group) {
			group.count += count;
		} else {
			data.groups.push({ id: newId(), name, count, canWork });
		}
	}
	for (const npc of cargo.npcs) {
		data.npcs.push({ ...npc, id: data.npcs.some(entry => entry.id === npc.id) ? newId() : npc.id });
	}
	return lost;
}

/** True when a caravan carries nothing. */
export function isEmptyCargo(cargo) {
	return RESOURCES.every(key => !(cargo.resources[key] > 0)) && !cargo.groups.length && !cargo.npcs.length;
}

/**
 * What a supply route takes from a city this time: each resource up to the route's amount without going under its
 * reserve, and the people asked for from the groups of those names. dispatchCaravan then keeps busy people home.
 */
export function routeLoad(data, route) {
	return {
		resources: Object.fromEntries(RESOURCES.map(key => {
			const { amount, reserve } = route.resources[key];
			return [key, Math.max(0, Math.min(amount, round(data.resources[key].value - reserve)))];
		})),
		groups: route.groups.map(({ name, count }) => ({
			id: data.groups.find(group => group.name.trim().toLowerCase() === name.trim().toLowerCase())?.id,
			count
		})).filter(group => group.id && group.count > 0),
		npcs: []
	};
}
