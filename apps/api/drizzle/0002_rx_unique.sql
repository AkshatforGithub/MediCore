CREATE UNIQUE INDEX "prescriptions_one_active_uq" ON "prescriptions" ("patient_id", lower("medication")) WHERE "status" = 'active';
