import type { LaneStats, ResourceLane } from './types.js';

export class LaneSemaphore {
  private active: Record<ResourceLane, number> = { api: 0, cpu: 0, gpu: 0 };
  private limits: Record<ResourceLane, number>;

  constructor(limits?: Partial<Record<ResourceLane, number>>) {
    this.limits = {
      api: limits?.api ?? Math.max(1, Number(process.env.LANE_LIMIT_API ?? 4)),
      cpu: limits?.cpu ?? Math.max(1, Number(process.env.LANE_LIMIT_CPU ?? 1)),
      gpu: limits?.gpu ?? Math.max(1, Number(process.env.LANE_LIMIT_GPU ?? 1)),
    };
  }

  tryAcquire(lane: ResourceLane): boolean {
    if (this.active[lane] >= this.limits[lane]) return false;
    this.active[lane] += 1;
    return true;
  }

  release(lane: ResourceLane): void {
    this.active[lane] = Math.max(0, this.active[lane] - 1);
  }

  stats(): LaneStats {
    return {
      api: { active: this.active.api, limit: this.limits.api },
      cpu: { active: this.active.cpu, limit: this.limits.cpu },
      gpu: { active: this.active.gpu, limit: this.limits.gpu },
    };
  }
}
