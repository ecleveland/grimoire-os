-- SRD 5.2.1 has no subraces. Lineages are trait choices on the species.

-- DropForeignKey
ALTER TABLE "subraces" DROP CONSTRAINT "subraces_raceId_fkey";

-- DropTable
DROP TABLE "subraces";
