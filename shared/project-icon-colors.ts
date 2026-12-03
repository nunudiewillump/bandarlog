export const projectIconColors = ['forest', 'ocean', 'plum', 'clay', 'amber'] as const;
export type ProjectIconColor = (typeof projectIconColors)[number];

export const projectIconColorNames: Record<ProjectIconColor, string> = {
  forest: 'Verde bosque',
  ocean: 'Azul océano',
  plum: 'Ciruela',
  clay: 'Terracota',
  amber: 'Ámbar',
};
