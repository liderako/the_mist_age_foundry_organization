import { RESOURCES } from "./constants.js";
import { cargoText, shipRoute } from "./days.js";
import { deliverCaravan, dispatchCaravan, getPopulation, isEmptyCargo } from "./logic.js";
import { ensureGroup, getCities, getHeadquarters, getRules, networkDay } from "./network.js";

const { DialogV2 } = foundry.applications.api;
const escape = text => foundry.utils.escapeHTML(text);

function localize(key, data) {
	return data ? game.i18n.format(`MIST_ORG.Caravans.${key}`, data) : game.i18n.localize(`MIST_ORG.Caravans.${key}`);
}

/**
 * Sends a caravan from a city to another city of its network: resources, free people of each group and free NPCs. They
 * leave the city now and arrive after the chosen days; with 0 days they move at once.
 */
export async function sendCaravan(city) {
	const hq = getHeadquarters(city);
	const others = hq ? getCities(hq).filter(other => other !== city) : [];
	if (!others.length) {
		ui.notifications.warn(localize("NoCities"));
		return;
	}
	const data = city.system;
	const population = getPopulation(data);
	const resourceRows = RESOURCES.map(key => `
		<label class="mist-org-worker">
			<span class="name">${game.i18n.localize(`MIST_ORG.Resources.${key}`)}</span>
			<span class="hint">${localize("Have", { amount: data.resources[key].value })}</span>
			<input type="number" name="resource.${key}" value="0" min="0" max="${Math.max(0, data.resources[key].value)}" step="any">
		</label>`).join("");
	const groupRows = data.groups.map(group => {
		const free = Math.max(0, group.count - (population.busyGroups[group.id] ?? 0));
		return `
			<label class="mist-org-worker">
				<span class="name">${escape(group.name)}</span>
				<span class="hint">${game.i18n.format("MIST_ORG.Workers.Free", { free, count: group.count })}</span>
				<input type="number" name="group.${group.id}" value="0" min="0" max="${free}" step="1" ${free ? "" : "disabled"}>
			</label>`;
	}).join("");
	const npcRows = data.npcs.map(npc => {
		const busy = population.busyNpcs[npc.id];
		return `
			<label class="mist-org-worker">
				<span class="name">${escape(npc.name)}</span>
				<span class="hint">${busy ? localize("Busy") : escape(npc.role)}</span>
				<input type="checkbox" name="npc.${npc.id}" ${busy ? "disabled" : ""}>
			</label>`;
	}).join("");
	const options = others.map(other => `<option value="${other.uuid}">${escape(other.name)}</option>`).join("");

	const choice = await DialogV2.prompt({
		window: { title: localize("Title", { name: city.name }), icon: "fa-solid fa-horse" },
		position: { width: 500 },
		classes: ["mist-org-dialog"],
		content: `
			<div class="form-group"><label>${localize("To")}</label><div class="form-fields"><select name="to">${options}</select></div></div>
			<div class="form-group"><label>${localize("Days")}</label><div class="form-fields"><input type="number" name="days" value="1" min="0" step="1"></div>
				<p class="hint">${localize("DaysHint")}</p></div>
			<h4>${localize("Resources")}</h4>
			<div class="mist-org-workers">${resourceRows}</div>
			<h4>${game.i18n.localize("MIST_ORG.Workers.Groups")}</h4>
			<div class="mist-org-workers">${groupRows || `<p>${localize("NoPeople")}</p>`}</div>
			<h4>${game.i18n.localize("MIST_ORG.Workers.Npcs")}</h4>
			<div class="mist-org-workers">${npcRows || `<p>${localize("NoPeople")}</p>`}</div>`,
		ok: {
			label: localize("Send"),
			icon: "fa-solid fa-horse",
			callback: (event, button) => {
				const form = button.form;
				const number = input => Math.max(0, Number(input?.value) || 0);
				return {
					to: form.elements.to.value,
					days: Math.round(number(form.elements.days)),
					resources: Object.fromEntries(RESOURCES.map(key => [key, number(form.elements[`resource.${key}`])])),
					groups: [...form.querySelectorAll("input[name^='group.']")].map(input => ({ id: input.name.slice(6), count: number(input) })).filter(group => group.count > 0),
					npcs: [...form.querySelectorAll("input[name^='npc.']:checked")].map(input => input.name.slice(4))
				};
			}
		}
	});
	if (!choice) {
		return;
	}
	const target = others.find(other => other.uuid === choice.to);
	const source = city.system.toObject();
	const cargo = dispatchCaravan(source, choice);
	if (isEmptyCargo(cargo)) {
		ui.notifications.warn(localize("Empty"));
		return;
	}
	if (choice.days === 0) {
		const destination = target.system.toObject();
		deliverCaravan(destination, cargo, () => foundry.utils.randomID(), getRules(target));
		await city.update({ system: source });
		await target.update({ system: destination });
		ui.notifications.info(localize("Moved", { from: city.name, to: target.name, cargo: cargoText(cargo) }));
		return;
	}
	const today = networkDay(hq);
	const caravans = hq.system.toObject().caravans;
	caravans.push({ id: foundry.utils.randomID(), from: city.uuid, to: target.uuid, departed: today, arrives: today + choice.days, ...cargo });
	await city.update({ system: source });
	await hq.update({ "system.caravans": caravans });
	ui.notifications.info(localize("Sent", { from: city.name, to: target.name, days: choice.days, cargo: cargoText(cargo) }));
}

/** Turns a caravan back: its cargo returns to the city it left at once. */
export async function cancelCaravan(hq, caravanId) {
	const caravans = hq.system.toObject().caravans;
	const caravan = caravans.find(entry => entry.id === caravanId);
	const origin = fromUuidSync(caravan.from, { strict: false });
	const confirmed = await DialogV2.confirm({
		window: { title: localize("Cancel") },
		content: `<p>${localize("CancelConfirm", { cargo: escape(cargoText(caravan)), city: escape(origin?.name ?? "?") })}</p>`
	});
	if (!confirmed) {
		return;
	}
	if (origin) {
		const data = origin.system.toObject();
		deliverCaravan(data, caravan, () => foundry.utils.randomID(), getRules(origin));
		await origin.update({ system: data });
	}
	await hq.update({ "system.caravans": caravans.filter(entry => entry.id !== caravanId) });
}

/** Moves a project that is not running to another city of the network. */
export async function moveProject(city, projectId) {
	const hq = getHeadquarters(city);
	const others = hq ? getCities(hq).filter(other => other !== city) : [];
	if (!others.length) {
		ui.notifications.warn(localize("NoCities"));
		return;
	}
	const project = city.system.projects.find(entry => entry.id === projectId);
	const targetUuid = await DialogV2.prompt({
		window: { title: game.i18n.format("MIST_ORG.Project.MoveTitle", { name: project.name }), icon: "fa-solid fa-route" },
		content: `<div class="form-group"><label>${localize("To")}</label><div class="form-fields"><select name="to">${others.map(other => `<option value="${other.uuid}">${escape(other.name)}</option>`).join("")}</select></div></div>`,
		ok: { label: game.i18n.localize("MIST_ORG.Project.Move"), callback: (event, button) => button.form.elements.to.value }
	});
	const target = others.find(other => other.uuid === targetUuid);
	if (!target) {
		return;
	}
	const moved = { ...city.system.toObject().projects.find(entry => entry.id === projectId), assigned: { groups: [], npcs: [] } };
	await target.update({ "system.projects": [...target.system.toObject().projects, moved] });
	await city.update({ "system.projects": city.system.toObject().projects.filter(entry => entry.id !== projectId) });
}

function routeText(route, key) {
	return game.i18n.format(`MIST_ORG.Routes.${key}`, route);
}

/**
 * Creates or edits a supply route of a headquarters: which city supplies which, how often, how long on the road, how
 * much of each resource it sends and what it keeps, and how many free people of each group go along.
 */
export async function editRoute(hq, routeId = null) {
	const cities = getCities(hq);
	if (cities.length < 2) {
		ui.notifications.warn(localize("NoCities"));
		return;
	}
	const routes = hq.system.toObject().routes;
	const route = routes.find(entry => entry.id === routeId) ?? {
		...hq.system.schema.getField("routes").element.getInitialValue(),
		from: cities[0].uuid,
		to: cities[1].uuid
	};
	const cityOptions = selected => cities.map(city => `<option value="${city.uuid}" ${city.uuid === selected ? "selected" : ""}>${escape(city.name)}</option>`).join("");
	const resourceRows = RESOURCES.map(key => `
		<tr>
			<td class="name">${game.i18n.localize(`MIST_ORG.Resources.${key}`)}</td>
			<td><input type="number" name="amount.${key}" value="${route.resources[key].amount}" min="0" step="any"></td>
			<td><input type="number" name="reserve.${key}" value="${route.resources[key].reserve}" min="0" step="any"></td>
		</tr>`).join("");
	// Every group name of the network, so people can be sent whichever city supplies.
	const names = [...new Map(cities.flatMap(city => city.system.groups).map(group => [group.name.trim().toLowerCase(), group.name])).values()];
	const groupRows = names.map(name => {
		const count = route.groups.find(group => group.name.trim().toLowerCase() === name.trim().toLowerCase())?.count ?? 0;
		return `
			<label class="mist-org-worker">
				<span class="name">${escape(name)}</span>
				<input type="number" name="group" data-name="${escape(name)}" value="${count}" min="0" step="1">
			</label>`;
	}).join("");

	const result = await DialogV2.prompt({
		window: { title: routeId ? game.i18n.localize("MIST_ORG.Routes.Edit") : game.i18n.localize("MIST_ORG.Routes.New"), icon: "fa-solid fa-route" },
		position: { width: 520 },
		classes: ["mist-org-dialog"],
		content: `
			<p class="hint">${game.i18n.localize("MIST_ORG.Routes.Hint")}</p>
			<div class="form-group"><label>${localize("From")}</label><div class="form-fields"><select name="from">${cityOptions(route.from)}</select></div></div>
			<div class="form-group"><label>${localize("To")}</label><div class="form-fields"><select name="to">${cityOptions(route.to)}</select></div></div>
			<div class="form-group"><label>${game.i18n.localize("MIST_ORG.Routes.Interval")}</label><div class="form-fields"><input type="number" name="interval" value="${route.interval}" min="1" step="1"></div></div>
			<div class="form-group"><label>${localize("Days")}</label><div class="form-fields"><input type="number" name="travel" value="${route.travel}" min="0" step="1"></div>
				<p class="hint">${localize("DaysHint")}</p></div>
			<div class="form-group"><label>${game.i18n.localize("MIST_ORG.Routes.Active")}</label><div class="form-fields"><input type="checkbox" name="active" ${route.active ? "checked" : ""}></div></div>
			<h4>${localize("Resources")}</h4>
			<table class="mist-org-table">
				<thead><tr><th></th><th>${game.i18n.localize("MIST_ORG.Routes.Amount")}</th><th data-tooltip="MIST_ORG.Routes.ReserveHint">${game.i18n.localize("MIST_ORG.Routes.Reserve")}</th></tr></thead>
				<tbody>${resourceRows}</tbody>
			</table>
			<h4>${game.i18n.localize("MIST_ORG.Workers.Groups")}</h4>
			<p class="hint">${game.i18n.localize("MIST_ORG.Routes.PeopleHint")}</p>
			<div class="mist-org-workers">${groupRows || `<p>${localize("NoPeople")}</p>`}</div>`,
		ok: {
			label: game.i18n.localize("MIST_ORG.Routes.Save"),
			icon: "fa-solid fa-floppy-disk",
			callback: (event, button) => {
				const form = button.form;
				const number = input => Math.max(0, Number(input?.value) || 0);
				return {
					from: form.elements.from.value,
					to: form.elements.to.value,
					interval: Math.max(1, Math.round(number(form.elements.interval))),
					travel: Math.round(number(form.elements.travel)),
					active: form.elements.active.checked,
					resources: Object.fromEntries(RESOURCES.map(key => [key, {
						amount: number(form.elements[`amount.${key}`]),
						reserve: number(form.elements[`reserve.${key}`])
					}])),
					groups: [...form.querySelectorAll("input[name='group']")]
						.map(input => ({ name: input.dataset.name, count: Math.round(number(input)) }))
						.filter(group => group.count > 0)
				};
			}
		}
	});
	if (!result) {
		return;
	}
	if (result.from === result.to) {
		ui.notifications.warn(game.i18n.localize("MIST_ORG.Routes.SameCity"));
		return;
	}
	Object.assign(route, result);
	// A new or re-enabled route sends its first caravan on the next day.
	if (!routeId || route.next <= networkDay(hq)) {
		route.next = networkDay(hq) + 1;
	}
	if (!routeId) {
		routes.push(route);
	}
	await hq.update({ "system.routes": routes });
}

export async function deleteRoute(hq, routeId) {
	const confirmed = await DialogV2.confirm({
		window: { title: game.i18n.localize("MIST_ORG.Routes.Delete") },
		content: `<p>${game.i18n.localize("MIST_ORG.Routes.DeleteConfirm")}</p>`
	});
	if (confirmed) {
		await hq.update({ "system.routes": hq.system.toObject().routes.filter(route => route.id !== routeId) });
	}
}

/** Pauses a route or starts it again; a started route sends its next caravan on the next day. */
export async function toggleRoute(hq, routeId) {
	const routes = hq.system.toObject().routes;
	const route = routes.find(entry => entry.id === routeId);
	route.active = !route.active;
	if (route.active) {
		route.next = Math.max(route.next, networkDay(hq) + 1);
	}
	await hq.update({ "system.routes": routes });
}

/** Sends a route's caravan right now instead of waiting for its day. */
export async function sendRouteNow(hq, routeId) {
	const { caravans, routes } = hq.system.toObject();
	const route = routes.find(entry => entry.id === routeId);
	const origin = fromUuidSync(route.from, { strict: false });
	const destination = fromUuidSync(route.to, { strict: false });
	const originData = origin?.system.toObject();
	const destinationData = destination?.system.toObject();
	const { cargo, skipped } = shipRoute(route, originData, destinationData, caravans, networkDay(hq), destination ? getRules(destination) : undefined);
	if (skipped) {
		ui.notifications.warn(game.i18n.localize(`MIST_ORG.Routes.Skipped.${skipped}`));
		return;
	}
	await origin.update({ system: originData });
	if (route.travel === 0) {
		await destination.update({ system: destinationData });
	}
	await hq.update({ "system.caravans": caravans, "system.routes": routes });
	ui.notifications.info(routeText({ from: origin.name, to: destination.name, cargo: cargoText(cargo) }, "SentNow"));
}

/**
 * Copies a project into one or more other cities of the network. Each copy is a new project that has not started: no
 * progress, no workers and no links to the projects of the city it came from. A locked project stays locked.
 */
export async function copyProject(city, projectId) {
	const hq = getHeadquarters(city);
	const others = hq ? getCities(hq).filter(other => other !== city) : [];
	if (!others.length) {
		ui.notifications.warn(localize("NoCities"));
		return;
	}
	const project = city.system.projects.find(entry => entry.id === projectId);
	const rows = others.map(other => `
		<label class="mist-org-worker">
			<span class="name">${escape(other.name)}</span>
			<input type="checkbox" name="city" value="${other.uuid}">
		</label>`).join("");
	const targets = await DialogV2.prompt({
		window: { title: game.i18n.format("MIST_ORG.Project.CopyTitle", { name: project.name }), icon: "fa-solid fa-copy" },
		classes: ["mist-org-dialog"],
		content: `<p class="hint">${game.i18n.localize("MIST_ORG.Project.CopyHint")}</p><div class="mist-org-workers">${rows}</div>`,
		ok: {
			label: game.i18n.localize("MIST_ORG.Project.Copy"),
			icon: "fa-solid fa-copy",
			callback: (event, button) => [...button.form.querySelectorAll("input[name='city']:checked")].map(input => input.value)
		}
	});
	const chosen = others.filter(other => targets?.includes(other.uuid));
	if (!chosen.length) {
		return;
	}
	const source = city.system.toObject().projects.find(entry => entry.id === projectId);
	for (const target of chosen) {
		const data = target.system.toObject();
		const copy = {
			...structuredClone(source),
			id: foundry.utils.randomID(),
			status: source.status === "locked" ? "locked" : "available",
			progress: 0,
			assigned: { groups: [], npcs: [] },
			unlocks: [],
			// A reward to a group goes to the group of the same name in the new city, added there if it has none.
			rewards: source.rewards.flatMap(reward => {
				if (!reward.target.startsWith("group:")) {
					return [reward];
				}
				const group = city.system.groups.find(entry => `group:${entry.id}` === reward.target);
				return group ? [{ ...reward, target: `group:${ensureGroup(data, group.name, group.canWork)}` }] : [];
			})
		};
		data.projects.push(copy);
		await target.update({ "system.groups": data.groups, "system.projects": data.projects });
	}
	ui.notifications.info(game.i18n.format("MIST_ORG.Project.Copied", { name: project.name, cities: chosen.map(other => other.name).join(", ") }));
}
