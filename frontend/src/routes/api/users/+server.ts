import { error, json } from '@sveltejs/kit';
import { sql, ensureSchema } from '$lib/server/db';
import type { RequestHandler } from './$types';

const columns = sql`id, user_name AS "userName", first_name AS "firstName", last_name AS "lastName", email, phone`;

export const GET: RequestHandler = async () => {
	await ensureSchema();
	const users = await sql`SELECT ${columns} FROM users ORDER BY id`;
	return json(users);
};

export const POST: RequestHandler = async ({ request }) => {
	await ensureSchema();
	const body = await request.json().catch(() => null);
	const userName = typeof body?.userName === 'string' ? body.userName.trim() : '';
	if (!userName || userName.length > 20) throw error(400, 'userName is required (1–20 characters)');

	const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
	const [user] = await sql`
		INSERT INTO users (user_name, first_name, last_name, email, phone)
		VALUES (${userName}, ${str(body.firstName)}, ${str(body.lastName)}, ${str(body.email)}, ${str(body.phone)})
		ON CONFLICT (user_name) DO UPDATE SET user_name = EXCLUDED.user_name
		RETURNING ${columns}
	`;
	return json(user, { status: 201 });
};
