import { getPopulation } from "./logic.js";

function localize(key, data) {
	return data ? game.i18n.format(`MIST_ORG.Workers.${key}`, data) : game.i18n.localize(`MIST_ORG.Workers.${key}`);
}

/**
 * Asks who works on a project: how many people of each working group and which NPCs. Only people not busy on another
 * active project can be chosen. Resolves to {groups: [{id, count}], npcs: [id]}, or null if the dialog was closed.
 */
export async function chooseWorkers(actor, project, { button }) {
	const data = actor.system;
	const others = getPopulation(data, { except: project.id });
	const projectName = id => data.projects.find(entry => entry.id === id)?.name ?? "";
	const current = Object.fromEntries(project.assigned.groups.map(group => [group.id, group.count]));
	const escape = foundry.utils.escapeHTML;

	const groupRows = data.groups.filter(group => group.canWork).map(group => {
		const free = Math.max(0, group.count - (others.busyGroups[group.id] ?? 0));
		const value = Math.min(current[group.id] ?? 0, free);
		return `
			<label class="mist-org-worker">
				<span class="name">${escape(group.name)}</span>
				<span class="hint">${localize("Free", { free, count: group.count })}</span>
				<input type="number" name="group.${group.id}" value="${value}" min="0" max="${free}" step="1">
			</label>`;
	}).join("");
	const npcRows = data.npcs.filter(npc => npc.canWork).map(npc => {
		const busyOn = others.busyNpcs[npc.id];
		const checked = project.assigned.npcs.includes(npc.id) && !busyOn ? "checked" : "";
		const hint = busyOn ? localize("BusyOn", { project: escape(projectName(busyOn)) }) : escape(npc.role);
		return `
			<label class="mist-org-worker">
				<span class="name">${escape(npc.name)}</span>
				<span class="hint">${hint}</span>
				<input type="checkbox" name="npc.${npc.id}" ${checked} ${busyOn ? "disabled" : ""}>
			</label>`;
	}).join("");

	const content = `
		<p>${localize("Hint", { name: escape(project.name), workers: project.workers, free: others.free })}</p>
		<p class="mist-org-worker-total">${localize("Total")} <strong data-total>0</strong> / ${project.workers}</p>
		<h4>${localize("Groups")}</h4>
		<div class="mist-org-workers">${groupRows || `<p>${localize("NoGroups")}</p>`}</div>
		<h4>${localize("Npcs")}</h4>
		<div class="mist-org-workers">${npcRows || `<p>${localize("NoNpcs")}</p>`}</div>`;

	const read = form => ({
		groups: [...form.querySelectorAll("input[type=number]")]
			.map(input => ({ id: input.name.slice(6), count: Math.max(0, Math.min(Number(input.value) || 0, Number(input.max))) }))
			.filter(group => group.count > 0),
		npcs: [...form.querySelectorAll("input[type=checkbox]:checked")].map(input => input.name.slice(4))
	});
	const showTotal = form => {
		const { groups, npcs } = read(form);
		const total = groups.reduce((sum, group) => sum + group.count, 0) + npcs.length;
		const output = form.querySelector("[data-total]");
		output.textContent = total;
		output.classList.toggle("short", total < project.workers);
	};

	return foundry.applications.api.DialogV2.wait({
		window: { title: localize("Title", { name: project.name }), icon: "fa-solid fa-people-carry-box" },
		position: { width: 480 },
		classes: ["mist-org-dialog"],
		content,
		buttons: [{
			action: "ok",
			label: button,
			icon: "fa-solid fa-check",
			default: true,
			callback: (event, target) => read(target.form)
		}],
		render: (event, dialog) => {
			const form = dialog.element.querySelector("form");
			form.addEventListener("input", () => showTotal(form));
			showTotal(form);
		}
	});
}
