// The repeats people pick from a list (hourly, daily, weekdays, weekly) and the cron expressions they stand for. A
// schedule is stored as cron alone; the form finds the pick again from the expression, and shows any other as custom.

/** A repeat with the fields its pick needs: minutes past the hour, a time of day, days of the week (Sunday 0). */
export type Repeat =
	| { readonly kind: "hourly"; readonly minute: number }
	| { readonly kind: "daily" | "weekdays"; readonly time: string }
	| { readonly kind: "weekly"; readonly time: string; readonly days: readonly number[] }
	| { readonly kind: "custom"; readonly expression: string };

/** The cron expression of `repeat`. */
export function expressionOf(repeat: Repeat): string {
	switch (repeat.kind) {
		case "hourly":
			return `${repeat.minute} * * * *`;
		case "daily":
			return `${timeFields(repeat.time)} * * *`;
		case "weekdays":
			return `${timeFields(repeat.time)} * * 1-5`;
		case "weekly":
			return `${timeFields(repeat.time)} * * ${[...repeat.days].sort((a, b) => a - b).join(",")}`;
		case "custom":
			return repeat.expression.trim().replace(/\s+/g, " ");
	}
}

/** The repeat `expression` stands for: a pick of the list where it is one, else custom. */
export function repeatOf(expression: string): Repeat {
	const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(expression);
	if (hourly !== null) return { kind: "hourly", minute: Number(hourly[1]) };
	const daily = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6])*)$/.exec(expression);
	if (daily === null) return { kind: "custom", expression };
	const [, minute, hour, days] = daily as unknown as [string, string, string, string];
	const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
	if (days === "*") return { kind: "daily", time };
	if (days === "1-5") return { kind: "weekdays", time };
	return { kind: "weekly", time, days: days.split(",").map(Number) };
}

/** "09:05" as cron's minute and hour: "5 9". */
function timeFields(time: string): string {
	const [hour, minute] = time.split(":");
	return `${Number(minute)} ${Number(hour)}`;
}
