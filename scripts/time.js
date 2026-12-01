import { MODULE_ID } from "./constants.js";

/** Length of a day in seconds, from Simple Calendar, else the core calendar. */
export function secondsPerDay() {
	const time = globalThis.SimpleCalendar?.api?.getTimeConfiguration?.();
	if (time?.hoursInDay) {
		return time.hoursInDay * time.minutesInHour * time.secondsInMinute;
	}
	const days = game.time.calendar?.days;
	if (days?.hoursPerDay) {
		return days.hoursPerDay * days.minutesPerHour * days.secondsPerMinute;
	}
	return 86400;
}

/** The number of the current world day. */
export function worldDay() {
	return Math.floor(game.time.worldTime / secondsPerDay());
}

/**
 * Today for a headquarters or a city on its own, in the calendar's format. When its days follow the world time that is
 * the calendar's date; else it is the date of its own day count, which only its buttons move, so the sheet does not
 * jump with the calendar.
 */
export function currentDate(owner = null) {
	if (owner && !owner.system.followTime) {
		const day = owner.system.day ?? worldDay();
		try {
			const date = globalThis.SimpleCalendar?.api?.formatTimestamp?.(day * secondsPerDay())?.date;
			if (date) {
				return date;
			}
		} catch (error) {
			console.warn(`${MODULE_ID} | Simple Calendar date`, error);
		}
		return game.i18n.format("MIST_ORG.Day", { day });
	}
	try {
		const date = globalThis.SimpleCalendar?.api?.currentDateTimeDisplay?.()?.date;
		if (date) {
			return date;
		}
	} catch (error) {
		console.warn(`${MODULE_ID} | Simple Calendar date`, error);
	}
	return game.i18n.format("MIST_ORG.Day", { day: worldDay() });
}
