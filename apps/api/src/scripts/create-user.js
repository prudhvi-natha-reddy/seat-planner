// Usage: node src/scripts/create-user.js <email> <password> <name> <role>
// Elevated roles (organizer, staff, admin) cannot self-register, so they are created here.
import argon2 from "argon2";
import { ROLES } from "@ticketing/shared";
import { loadMongoUri } from "../lib/env.js";
import { connectDb, disconnectDb } from "../lib/db.js";
import { User } from "../modules/auth/user.model.js";

const [email, password, name, role] = process.argv.slice(2);
if (!email || !password || !name || !ROLES.includes(role)) {
  console.error(`Usage: create-user <email> <password> <name> <${ROLES.join("|")}>`);
  process.exit(1);
}
await connectDb(loadMongoUri());
await User.create({ email, name, role, passwordHash: await argon2.hash(password) });
console.log(`Created ${role} ${email}`);
await disconnectDb();
