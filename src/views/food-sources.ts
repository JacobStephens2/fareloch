const OPEN_FOOD_FACTS = '<a href="https://world.openfoodfacts.org" target="_blank" rel="noopener">Open Food Facts</a>';
const ODBL = '<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">Open Database Licence</a>';
const USDA = '<a href="https://fdc.nal.usda.gov" target="_blank" rel="noopener">USDA FoodData Central</a>';

// Which services the letters beside each food stand for. Open Food Facts asks for its name and licence.
export function foodSourcesLegend(): string {
  return `
    <div class="api-legend">
      <span class="legend-label">Sources:</span>
      <span class="legend-item"><span class="food-source source-fatsecret">FatSecret</span> FatSecret Platform</span>
      <span class="legend-item"><span class="food-source source-usda">USDA</span> <span>${USDA}</span></span>
      <span class="legend-item"><span class="food-source source-openfoodfacts">OFF</span> <span>${OPEN_FOOD_FACTS} (${ODBL})</span></span>
    </div>
  `;
}

export function packAttribution(sources: Set<string>): string {
  return [
    ...(sources.has('openfoodfacts') ? [`${OPEN_FOOD_FACTS} (${ODBL})`] : []),
    ...(sources.has('usda') ? [USDA] : []),
  ].join(' and ');
}

export const foodDataNotice = `
  <p class="text-muted food-data-notice">Foods come from ${OPEN_FOOD_FACTS}, made by its contributors and
  available under the ${ODBL}, and from ${USDA}, which is in the public domain.
  Searches online also ask <a href="https://platform.fatsecret.com" target="_blank" rel="noopener">FatSecret</a>.</p>
`;
