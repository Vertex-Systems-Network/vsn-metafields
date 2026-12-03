import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import process from "node:process";
import { readStagingIdentity } from "../../app/staging-identity.server.js";
import { resolveStagingShop } from "./staging-shop-selection.mjs";

const connectionString = process.env.DATABASE_URL;
const identity = readStagingIdentity(process.env);
if (!identity) throw new Error("Certified staging identity required.");
const expectedShop = identity.shop;

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

try {
  const rows = await prisma.session.findMany({
    where: { shop: expectedShop },
    select: { shop: true },
    take: 1,
  });
  process.stdout.write(resolveStagingShop(rows, expectedShop, process.env.PRODUCTION_SHOP));
} finally {
  await prisma.$disconnect();
}
