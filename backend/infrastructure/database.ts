import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { attachDatabasePool } from '@neon/functions';
import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required by the Mini Trello API.');

export const pool = new Pool({ connectionString, max: 5 });
attachDatabasePool(pool);

export const prisma = new PrismaClient({
  adapter: new PrismaPg(pool),
});
