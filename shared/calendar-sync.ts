export type CalendarPreferences = {
  assigned: boolean;
  commissions: boolean;
  projects: boolean;
  commissionIds: string[] | null;
  projectIds: string[] | null;
};

export type CalendarSettings = {
  enabled: boolean;
  version: number;
  linkVersion: number;
  lastReadAt: string | null;
  preferences: CalendarPreferences;
  options: {
    commissions: { id: string; name: string; project: string }[];
    projects: { id: string; name: string }[];
  };
  subscriptionUrl?: string;
};
