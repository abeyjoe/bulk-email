import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { z } from 'zod';

const prisma = new PrismaClient();

async function main() {
  const account = z.object({
    email: z.string().trim().toLowerCase().email(),
    name: z.string().trim().min(1),
    password: z.string().min(16).refine((password) => Buffer.byteLength(password) <= 72),
    role: z.enum([Role.ADMIN, Role.MANAGER]).default(Role.MANAGER),
  }).safeParse({
    email: process.env.ACCOUNT_EMAIL,
    name: process.env.ACCOUNT_NAME,
    password: process.env.ACCOUNT_PASSWORD,
    role: process.env.ACCOUNT_ROLE,
  });

  if (!account.success) {
    throw new Error('Set ACCOUNT_EMAIL, ACCOUNT_NAME, and ACCOUNT_PASSWORD (16 characters minimum, 72 bytes maximum). ACCOUNT_ROLE can be MANAGER or ADMIN.');
  }

  const { email, name, password, role } = account.data;
  const passwordHash = await bcrypt.hash(password, 10);
  await prisma.user.create({ data: { email, name, passwordHash, role } });
  console.log(`Created ${role} account for ${email}.`);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
