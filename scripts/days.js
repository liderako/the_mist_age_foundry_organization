import { HQ_TYPE, MODULE_ID, ORG_TYPE, RESOURCES, RESOURCE_ICONS } from "./constants.js";
import { advanceDays, deliverCaravan, dispatchCaravan, emptyReport, getAlerts, isEmptyCargo, mergeReport, round, routeLoad } from "./logic.js";
import { grantItems } from "./features.js";
import { getCities, getHeadquarters, getRules, networkDay, routeFlows } from "./network.js";
import { currentDate, secondsPerDay, worldDay } from "./time.js";

// Day counts are applied one after another, so overlapping time changes never count a day twice.
let queue = Promise.resolve();

function enqueue(actor, task) {
	queue = queue.then(task).catch(error => console.error(`${MODULE_ID} | ${actor.name}`, error));
}

/**
 * Counts the days that passed in the world. A headquarters counts them for all its cities together; a city on its own
 * counts its own. Called on the active GM.
 */
function onWorldTime() {
	if (!game.users.activeGM?.isSelf) {
		return;
	}
	const today = worldDay();
	for (const hq of game.actors.filter(actor => actor.type === HQ_TYPE && actor.system.followTime)) {
		enqueue(hq, () => catchUp(hq, today));
	}
	for (const city of game.actors.filter(actor => actor.type === ORG_TYPE && actor.system.followTime && !getHeadquarters(actor))) {
		enqueue(city, () => catchUp(city, today));
	}
}

async function catchUp(actor, today) {
	const last = actor.system.day;
	if (last === null || today < last) {
		// The first count, or time moved back: start counting from today without undoing anything.
		await actor.update({ "system.day": today });
		return;
	}
	if (today > last) {
		await (actor.type === HQ_TYPE ? passNetworkDays(actor, today - last, { day: today }) : passDays(actor, today - last, { day: today }));
	}
}

/** Lets days pass for a city on its own and posts what they brought. */
export async function passDays(actor, days, { day = null } = {}) {
	const before = actor.system.toObject();
	const { data, report } = advanceDays(before, days, Math.random, getRules(actor));
	data.day = day ?? (before.day ?? worldDay()) + days;
	// Without a headquarters, features meant for it stay with the base.
	report.features.push(...report.hqFeatures);
	await actor.update({ system: data });
	await grantItems(actor, report.features);
	await postReport(actor, {
		days,
		cities: [citySummary(actor, before, data, report)],
		caravans: [],
		shipments: [],
		alerts: []
	});
}

/**
 * Sends one caravan of a supply route from its city's data. With no days on the road it is unloaded at once; otherwise
 * it joins the caravans. Returns what happened, for the report; a route whose cities left the network sends nothing.
 */
export function shipRoute(route, origin, destination, caravans, today, rules = undefined) {
	route.next = today + route.interval;
	if (!origin || !destination) {
		return { route, skipped: "missing" };
	}
	const cargo = dispatchCaravan(origin, routeLoad(origin, route));
	if (isEmptyCargo(cargo)) {
		return { route, skipped: "empty" };
	}
	if (route.travel === 0) {
		deliverCaravan(destination, cargo, () => foundry.utils.randomID(), rules);
	} else {
		caravans.push({ id: foundry.utils.randomID(), from: route.from, to: route.to, departed: today, arrives: today + route.travel, ...cargo });
	}
	return { route, cargo };
}

/**
 * Lets days pass for every city of a headquarters, one day at a time: the cities work and eat, the caravans due that
 * day arrive, then the supply routes due that day send theirs. A caravan whose city left the network goes back where
 * it came from. One report covers them all.
 */
export async function passNetworkDays(hq, days, { day = null } = {}) {
	const end = day ?? networkDay(hq) + days;
	const first = end - days;
	const states = getCities(hq).map(actor => {
		const source = actor.system.toObject();
		return { actor, rules: getRules(actor), before: source, data: structuredClone(source), report: emptyReport() };
	});
	const stateOf = uuid => states.find(state => state.actor.uuid === uuid);
	const { caravans, routes } = hq.system.toObject();
	const arrived = [];
	const shipments = [];
	for (let current = first + 1; current <= end; current++) {
		for (const state of states) {
			const { data, report } = advanceDays(state.data, 1, Math.random, state.rules);
			state.data = data;
			mergeReport(state.report, report);
		}
		for (const caravan of caravans.filter(entry => entry.arrives <= current && !arrived.some(done => done.caravan === entry))) {
			const target = stateOf(caravan.to) ?? stateOf(caravan.from);
			const lost = target ? deliverCaravan(target.data, caravan, () => foundry.utils.randomID(), target.rules) : null;
			arrived.push({ caravan, target, lost });
		}
		for (const route of routes.filter(entry => entry.active && entry.next <= current)) {
			shipments.push(shipRoute(route, stateOf(route.from)?.data, stateOf(route.to)?.data, caravans, current, stateOf(route.to)?.rules));
		}
	}
	for (const state of states) {
		await state.actor.update({ system: state.data });
		await grantItems(state.actor, state.report.features);
	}
	const hqFeatures = states.flatMap(state => state.report.hqFeatures);
	await grantItems(hq, hqFeatures);
	await hq.update({
		"system.day": end,
		"system.caravans": caravans.filter(caravan => !arrived.some(done => done.caravan === caravan)),
		"system.routes": routes
	});

	const cityName = uuid => fromUuidSync(uuid, { strict: false })?.name ?? "?";
	await postReport(hq, {
		days,
		cities: states.map(state => citySummary(state.actor, state.before, state.data, state.report)),
		hqFeatures: hqFeatures.map(entry => entry.grant.name),
		shipments: shipments.map(({ route, cargo, skipped }) => ({
			route: `${cityName(route.from)} → ${cityName(route.to)}`,
			text: cargo
				? `${cargoText(cargo)} (${route.travel ? game.i18n.format("MIST_ORG.Caravans.InDays", { days: route.travel }) : game.i18n.localize("MIST_ORG.Routes.Delivered")})`
				: game.i18n.localize(`MIST_ORG.Routes.Skipped.${skipped}`),
			skipped: Boolean(skipped)
		})),
		caravans: arrived.map(({ caravan, target, lost }) => ({
			route: `${cityName(caravan.from)} → ${cityName(caravan.to)}`,
			cargo: cargoText(caravan),
			outcome: !target
				? game.i18n.localize("MIST_ORG.Caravans.Lost")
				: target.actor.uuid !== caravan.to
					? game.i18n.format("MIST_ORG.Caravans.Returned", { city: target.actor.name })
					: "",
			lost: lost && Object.keys(lost).length ? lostText(lost) : ""
		})),
		alerts: states.map(state => ({ name: state.actor.name, alerts: alertText(getAlerts(state.data, hq.system.alertFoodDays, state.rules, routeFlows(state.actor))) })).filter(entry => entry.alerts)
	});
}

/** Moves the world time a number of days, or, for a network or city that ignores the world time, only its own days. */
export async function advanceButton(actor, days) {
	const owner = actor.type === HQ_TYPE ? actor : getHeadquarters(actor) ?? actor;
	if (owner.system.followTime) {
		await game.time.advance(days * secondsPerDay());
	} else if (owner.type === HQ_TYPE) {
		await passNetworkDays(owner, days);
	} else {
		await passDays(owner, days);
	}
}

function signed(value) {
	return value > 0 ? `+${value}` : `${value}`;
}

function resourceLabel(key) {
	return game.i18n.localize(`MIST_ORG.Resources.${key}`);
}

/** "5 Supplies, 4 Rangers, Бо": what a caravan carries. */
export function cargoText(cargo) {
	return [
		...RESOURCES.filter(key => cargo.resources[key] > 0).map(key => `${cargo.resources[key]} ${resourceLabel(key)}`),
		...cargo.groups.map(group => `${group.count} ${group.name}`),
		...cargo.npcs.map(npc => npc.name)
	].join(", ");
}

function lostText(lost) {
	return Object.entries(lost).map(([key, amount]) => `${amount} ${resourceLabel(key)}`).join(", ");
}

export function alertText(alerts) {
	return alerts.map(alert => game.i18n.localize(`MIST_ORG.Alerts.${alert}`)).join(", ");
}

/** What one city's report shows. */
function citySummary(actor, before, after, report) {
	const projectName = id => after.projects.find(project => project.id === id)?.name ?? id;
	const targetLabel = target => (RESOURCES.includes(target) ? resourceLabel(target) : after.groups.find(group => `group:${group.id}` === target)?.name ?? target);
	return {
		name: actor.name,
		img: actor.img,
		resources: RESOURCES.map(key => ({
			icon: RESOURCE_ICONS[key],
			label: resourceLabel(key),
			before: before.resources[key].value,
			after: after.resources[key].value,
			change: signed(round(after.resources[key].value - before.resources[key].value)),
			negative: after.resources[key].value < 0
		})),
		eaten: report.eaten,
		yields: Object.entries(report.yields).map(([id, gains]) => ({
			name: projectName(id),
			gains: Object.entries(gains).map(([target, amount]) => `${signed(amount)} ${targetLabel(target)}`).join(", ")
		})),
		completed: report.completed.map(projectName),
		unlocked: report.unlocked.map(projectName),
		features: report.features.map(entry => entry.grant.name),
		// Losses are kept by resource, with "people" for recruits that did not fit.
		lost: lostText(report.lost)
	};
}

async function postReport(actor, { days, cities, caravans, shipments, alerts, hqFeatures = [] }) {
	const content = await foundry.applications.handlebars.renderTemplate(`modules/${MODULE_ID}/templates/report.hbs`, {
		name: actor.name,
		date: currentDate(actor),
		days,
		network: actor.type === HQ_TYPE,
		cities,
		caravans,
		shipments,
		hqFeatures,
		alerts
	});
	// Everyone who can see the organization or network gets the report.
	const whisper = game.users.filter(user => actor.testUserPermission(user, "OBSERVER")).map(user => user.id);
	await ChatMessage.implementation.create({ speaker: ChatMessage.implementation.getSpeaker({ actor }), content, whisper });
}

/** Called during init. */
export function registerDays() {
	Hooks.on("updateWorldTime", onWorldTime);
	// Days that passed while no GM was connected are counted when one connects.
	Hooks.once("ready", onWorldTime);
}

/** Asks how many days to let pass; null if the dialog is closed. */
export async function askDays() {
	const localize = key => game.i18n.localize(`MIST_ORG.Days.${key}`);
	return foundry.applications.api.DialogV2.prompt({
		window: { title: localize("PassTitle"), icon: "fa-solid fa-forward" },
		content: `<div class="form-group"><label>${localize("Count")}</label><div class="form-fields"><input type="number" name="days" value="1" min="1" step="1" autofocus></div></div>`,
		ok: { label: localize("Pass"), callback: (event, button) => Math.round(Number(button.form.elements.days.value)) }
	});
}
