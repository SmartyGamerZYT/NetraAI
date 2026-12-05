import type { jsPDF } from 'jspdf';

export type LandReportImage = { name: string; width: number; height: number; validPixels: number; vegetationPixels: number; waterPixels: number; builtPixels: number; barePixels: number; preview?: string };
export type LandReportData = {
  images: LandReportImage[]; validPixels: number; vegetationPixels: number; waterPixels: number; builtPixels: number; barePixels: number; coordinates: string;
  satellite?: { lst?: number; lstDate?: string; ndvi?: number; ndviDate?: string }; satelliteError?: string;
  environment?: {
    elevation?: { metres?: number; source?: string };
    fertility?: { status: string; classification: string };
    soil?: { available?: boolean; note?: string; values?: Record<string, { value: number; unit: string } | undefined> }; soilError?: string;
    weather?: { available?: boolean; period: string; meanDailyHighCelsius?: number; meanDailyLowCelsius?: number; daysAbove35C?: number; daysBelow5C?: number; precipitationTotalMm?: number; recentSoilMoistureM3M3?: number; moistureStatus?: string; note: string };
    weatherError?: string; waterTable?: { status: string; note: string; value?: number; unit?: string; date?: string; distanceKm?: number; source?: string };
  };
  environmentError?: string; note: string;
};

export async function createLandReportPdf(landResult: LandReportData): Promise<jsPDF> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' }); const margin = 16; const maxWidth = 178; let y = 18;
  const heading = (text: string) => { if (y > 265) { pdf.addPage(); y = 18; } pdf.setFont('helvetica','bold'); pdf.setFontSize(12); pdf.setTextColor(26,92,69); pdf.text(text,margin,y); y += 7; pdf.setDrawColor(218,231,224); pdf.line(margin,y-3,194,y-3); };
  const line = (label: string, value: unknown) => { const text = `${label}: ${value === undefined || value === null || value === '' ? 'Not available' : String(value)}`; pdf.setFont('helvetica','normal'); pdf.setFontSize(9); pdf.setTextColor(58,72,66); const wrapped = pdf.splitTextToSize(text,maxWidth); if(y+wrapped.length*4.0>278){pdf.addPage();y=18;} pdf.text(wrapped,margin,y); y += wrapped.length*4.0+0.7; };
  const percent = (n:number) => landResult.validPixels ? `${(100*n/landResult.validPixels).toFixed(1)}%` : 'Not available';
  pdf.setFillColor(20,125,91);pdf.rect(0,0,210,11,'F');pdf.setFont('helvetica','bold');pdf.setTextColor(255,255,255);pdf.setFontSize(8);pdf.text('NETRAAI  |  LAND CONDITION REPORT',margin,7.5);
  pdf.setTextColor(31,48,41);pdf.setFontSize(20);pdf.text('Site analysis report',margin,23);y=32;
  line('Generated',new Date().toLocaleString());line('Coordinates (WGS 84)',landResult.coordinates);line('Photos analyzed',landResult.images.length);line('Total RGB image pixels scanned',landResult.validPixels.toLocaleString());
  heading('Photo pixel analysis (visual estimate)');
  line('Vegetation-like color',`${landResult.vegetationPixels.toLocaleString()} pixels (${percent(landResult.vegetationPixels)})`);
  line('Water-like color',`${landResult.waterPixels.toLocaleString()} pixels (${percent(landResult.waterPixels)})`);
  line('Built-like color',`${landResult.builtPixels.toLocaleString()} pixels (${percent(landResult.builtPixels)})`);
  line('Bare-land-like color',`${landResult.barePixels.toLocaleString()} pixels (${percent(landResult.barePixels)})`);
  line('Other',`${Math.max(0,landResult.validPixels-landResult.vegetationPixels-landResult.waterPixels-landResult.builtPixels-landResult.barePixels).toLocaleString()} pixels`);
  heading('Satellite observations at supplied coordinates');
  line('Landsat daytime land-surface temperature',landResult.satellite?.lst===undefined?'Not available':`${landResult.satellite.lst.toFixed(2)} degrees C`);line('Landsat capture date',landResult.satellite?.lstDate);
  line('Sentinel-2 NDVI',landResult.satellite?.ndvi?.toFixed(3));line('Sentinel-2 capture date',landResult.satellite?.ndviDate);if(landResult.satelliteError)line('Satellite data note',landResult.satelliteError);
  const env=landResult.environment;
  heading('Terrain, soil, and water indicators');line('Terrain elevation',env?.elevation?.metres===undefined?undefined:`${env.elevation.metres} m above sea level (${env.elevation.source||'DEM'})`);
  line('Soil fertility screen',env?.fertility?.status);line('Fertility interpretation',env?.fertility?.classification);
  for(const [key,label] of [['phh2o','Soil pH'],['soc','Soil organic carbon'],['nitrogen','Soil nitrogen'],['clay','Clay fraction'],['sand','Sand fraction']] as const){const v=env?.soil?.values?.[key];line(label,v?`${v.value} ${v.unit}`:undefined);}
  line('Soil data note',env?.soil?.note);line('Groundwater observation',env?.waterTable?.status);
  if(env?.waterTable?.value!==undefined)line('Nearby well reading',`${env.waterTable.value} ${env.waterTable.unit||''} below ground; ${env.waterTable.date||'date unavailable'}; ${env.waterTable.distanceKm??'distance unavailable'} km away`);
  line('Groundwater source note',env?.waterTable?.note);
  heading('Recent climate and topsoil moisture');line('Data period',env?.weather?.period);line('Mean daily maximum air temperature',env?.weather?.meanDailyHighCelsius===undefined?undefined:`${env.weather.meanDailyHighCelsius} degrees C`);line('Mean daily minimum air temperature',env?.weather?.meanDailyLowCelsius===undefined?undefined:`${env.weather.meanDailyLowCelsius} degrees C`);
  line('Days with maximum temperature >= 35 C',env?.weather?.daysAbove35C);line('Days with minimum temperature <= 5 C',env?.weather?.daysBelow5C);line('Precipitation total',env?.weather?.precipitationTotalMm===undefined?undefined:`${env.weather.precipitationTotalMm} mm`);
  line('Modelled soil moisture at 0-7 cm',env?.weather?.recentSoilMoistureM3M3===undefined?undefined:`${env.weather.recentSoilMoistureM3M3} m3/m3`);line('Soil moisture comparison',env?.weather?.moistureStatus);line('Climate/moisture data note',env?.weather?.note);if(landResult.environmentError)line('Environmental API note',landResult.environmentError);
  heading('Methods and interpretation');line('Image method',landResult.note);line('API sources','Microsoft Planetary Computer / USGS Landsat and Copernicus Sentinel-2; SoilGrids; Open-Meteo Archive and Copernicus DEM; USGS Water Data when nearby well readings exist.');
  line('Important limitation','RGB color classes are not a field soil test and do not measure groundwater. Soil moisture and temperature are gridded estimates; a nearby well value is not a measurement of this parcel. Verify soil, drainage, site access, and land status on site.');
  for(const [index,image] of landResult.images.entries()){pdf.addPage();y=18;heading(`Photo ${index+1}: ${image.name}`);line('Image dimensions',`${image.width.toLocaleString()} x ${image.height.toLocaleString()} pixels`);line('Analyzed pixels',image.validPixels.toLocaleString());line('Vegetation-like pixels',`${image.vegetationPixels.toLocaleString()} (${image.validPixels?(100*image.vegetationPixels/image.validPixels).toFixed(1):0}%)`);line('Water-like pixels',`${image.waterPixels.toLocaleString()} (${image.validPixels?(100*image.waterPixels/image.validPixels).toFixed(1):0}%)`);line('Built-like pixels',`${image.builtPixels.toLocaleString()} (${image.validPixels?(100*image.builtPixels/image.validPixels).toFixed(1):0}%)`);line('Bare-land-like pixels',`${image.barePixels.toLocaleString()} (${image.validPixels?(100*image.barePixels/image.validPixels).toFixed(1):0}%)`);if(image.preview){const props=pdf.getImageProperties(image.preview);const scale=Math.min(maxWidth/props.width,150/props.height);const w=props.width*scale;const h=props.height*scale;if(y+h>276){pdf.addPage();y=18;}pdf.addImage(image.preview,'PNG',margin,y,w,h);}}
  const pageCount=pdf.getNumberOfPages();for(let page=1;page<=pageCount;page++){pdf.setPage(page);pdf.setFont('helvetica','normal');pdf.setFontSize(8);pdf.setTextColor(130,143,135);pdf.text(`NetraAI · ${landResult.coordinates}`,margin,288);pdf.text(`${page} / ${pageCount}`,194,288,{align:'right'});}
  return pdf;
}


