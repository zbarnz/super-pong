import postgres from 'postgres';
import { env } from '$env/dynamic/private';

export const sql = postgres(env.DATABASE_URL || 'postgres://admin:password@localhost:5435/superpong');

let ready: Promise<unknown> | undefined;

/** Create tables on first use. Swap for real migrations once the schema starts changing. */
export function ensureSchema() {
	ready ??= sql`
		CREATE TABLE IF NOT EXISTS users (
			id         SERIAL PRIMARY KEY,
			user_name  TEXT NOT NULL UNIQUE,
			first_name TEXT,
			last_name  TEXT,
			email      TEXT,
			phone      TEXT,
			created_at TIMESTAMPTZ NOT NULL DEFAULT now()
		)
	`.catch((err) => {
		ready = undefined; // retry on the next request (e.g. DB wasn't up yet)
		throw err;
	});
	return ready;
}
