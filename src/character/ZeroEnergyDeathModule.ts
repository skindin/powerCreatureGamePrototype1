export interface ZeroEnergyDeathModuleConfig {
  enabled?: boolean;
}

/**
 * ZeroEnergyDeathModule
 *
 * Kills and respawns a character immediately whenever their EnergyPool
 * stored energy reservoir reaches 0 Joules.
 */
export class ZeroEnergyDeathModule {
  public id = "zeroEnergyDeath";
  public name = "Zero-Energy Death";
  public enabled: boolean;

  constructor(config?: ZeroEnergyDeathModuleConfig) {
    this.enabled = config?.enabled ?? true;
  }

  public toConfig(): ZeroEnergyDeathModuleConfig {
    return {
      enabled: this.enabled,
    };
  }
}
