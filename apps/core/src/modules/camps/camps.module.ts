import { Module } from "@nestjs/common";
import { CampsController } from "./camps.controller";

/** MEDICAL CAMPS #1156 — the camp's routes. App-only: no subscription and no job in this PR. */
@Module({ controllers: [CampsController] })
export class CampsModule {}
