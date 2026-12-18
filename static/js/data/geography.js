// Reference geography used to SHAPE the illustrative demonstration layers.
// Metro coordinates are real; populations are rounded approximations used only
// to place density. None of these values are presented as verified statistics.

export const METROS = [
  ['New York', -74.0, 40.71, 19.5], ['Los Angeles', -118.24, 34.05, 12.9], ['Chicago', -87.63, 41.88, 9.3],
  ['Dallas–Fort Worth', -96.9, 32.8, 8.1], ['Houston', -95.37, 29.76, 7.5], ['Washington', -77.04, 38.9, 6.3],
  ['Philadelphia', -75.16, 39.95, 6.2], ['Miami', -80.19, 25.9, 6.2], ['Atlanta', -84.39, 33.75, 6.3],
  ['Boston', -71.06, 42.36, 4.9], ['Phoenix', -112.07, 33.45, 5.0], ['San Francisco', -122.27, 37.8, 4.6],
  ['Riverside', -117.3, 33.98, 4.6], ['Detroit', -83.05, 42.33, 4.3], ['Seattle', -122.33, 47.61, 4.0],
  ['Minneapolis', -93.27, 44.98, 3.7], ['San Diego', -117.16, 32.72, 3.3], ['Tampa', -82.46, 27.95, 3.3],
  ['Denver', -104.99, 39.74, 3.0], ['Baltimore', -76.61, 39.29, 2.8], ['St. Louis', -90.2, 38.63, 2.8],
  ['Orlando', -81.38, 28.54, 2.8], ['Charlotte', -80.84, 35.23, 2.8], ['San Antonio', -98.49, 29.42, 2.6],
  ['Portland', -122.68, 45.52, 2.5], ['Sacramento', -121.49, 38.58, 2.4], ['Pittsburgh', -79.99, 40.44, 2.4],
  ['Austin', -97.74, 30.27, 2.4], ['Las Vegas', -115.14, 36.17, 2.3], ['Cincinnati', -84.51, 39.1, 2.3],
  ['Kansas City', -94.58, 39.1, 2.2], ['Columbus', -83.0, 39.96, 2.1], ['Indianapolis', -86.16, 39.77, 2.1],
  ['Cleveland', -81.69, 41.5, 2.1], ['Nashville', -86.78, 36.16, 2.0], ['San Jose', -121.89, 37.34, 2.0],
  ['Virginia Beach', -76.1, 36.85, 1.8], ['Jacksonville', -81.66, 30.33, 1.7], ['Providence', -71.41, 41.82, 1.7],
  ['Milwaukee', -87.91, 43.04, 1.6], ['Raleigh', -78.64, 35.78, 1.5], ['Oklahoma City', -97.52, 35.47, 1.4],
  ['Memphis', -90.05, 35.15, 1.3], ['Louisville', -85.76, 38.25, 1.3], ['Richmond', -77.44, 37.54, 1.3],
  ['Salt Lake City', -111.89, 40.76, 1.3], ['New Orleans', -90.07, 29.95, 1.0], ['Birmingham', -86.8, 33.52, 1.1],
  ['Buffalo', -78.88, 42.89, 1.2], ['Albuquerque', -106.65, 35.08, 0.9], ['Tucson', -110.97, 32.22, 1.0],
  ['Omaha', -95.93, 41.26, 1.0], ['Boise', -116.2, 43.62, 0.8], ['Honolulu', -157.86, 21.31, 1.0],
  ['Anchorage', -149.9, 61.22, 0.4], ['Spokane', -117.43, 47.66, 0.6], ['El Paso', -106.49, 31.76, 0.87],
  ['Little Rock', -92.29, 34.75, 0.75], ['Des Moines', -93.6, 41.59, 0.7], ['Jackson', -90.18, 32.3, 0.6],
  ['Knoxville', -83.92, 35.96, 0.9], ['Albany', -73.76, 42.65, 0.9], ['Greenville', -82.39, 34.85, 0.95],
  ['Tulsa', -95.99, 36.15, 1.0], ['Fresno', -119.79, 36.74, 1.0], ['Wichita', -97.34, 37.69, 0.65],
  ['Madison', -89.4, 43.07, 0.68], ['Billings', -108.5, 45.78, 0.18], ['Fargo', -96.79, 46.88, 0.25],
  ['Sioux Falls', -96.73, 43.55, 0.28], ['Pocatello', -112.45, 42.87, 0.1], ['Charleston', -79.93, 32.78, 0.8],
];

// Named regions used to group findings and for geographic comparison.
export const REGIONS = [
  { id: 'delta', name: 'Mississippi Delta', lon: -90.6, lat: 33.6 },
  { id: 'appalachia', name: 'Central Appalachia', lon: -82.3, lat: 37.6 },
  { id: 'blackbelt', name: 'Alabama Black Belt', lon: -87.4, lat: 32.4 },
  { id: 'rgv', name: 'Rio Grande Valley', lon: -98.3, lat: 26.6 },
  { id: 'plains', name: 'Northern Great Plains', lon: -101.5, lat: 44.8 },
  { id: 'fourcorners', name: 'Four Corners', lon: -109.5, lat: 36.2 },
  { id: 'ozarks', name: 'Ozark Highlands', lon: -92.6, lat: 36.4 },
  { id: 'centralvalley', name: 'California Central Valley', lon: -119.9, lat: 36.8 },
  { id: 'newengland', name: 'Northern New England', lon: -69.8, lat: 44.9 },
  { id: 'greatlakes', name: 'Upper Great Lakes', lon: -87.5, lat: 46.2 },
  { id: 'gulffl', name: 'Florida Gulf Coast', lon: -82.4, lat: 27.9 },
  { id: 'suncorridor', name: 'Arizona Sun Corridor', lon: -111.8, lat: 33.4 },
  { id: 'texas', name: 'Central Texas', lon: -97.6, lat: 31.0 },
  { id: 'gulf', name: 'Louisiana Gulf Coast', lon: -91.5, lat: 30.1 },
  { id: 'basin', name: 'Great Basin', lon: -116.5, lat: 40.3 },
  { id: 'pnw', name: 'Pacific Northwest', lon: -121.7, lat: 46.5 },
  { id: 'rustbelt', name: 'Industrial Midwest', lon: -82.0, lat: 41.2 },
  { id: 'coastalplain', name: 'Southeast Coastal Plain', lon: -81.8, lat: 32.0 },
  { id: 'rockies', name: 'Northern Rockies', lon: -111.5, lat: 45.8 },
  { id: 'boswash', name: 'Northeast Corridor', lon: -74.6, lat: 40.6 },
  { id: 'highplains', name: 'Southern High Plains', lon: -101.6, lat: 35.6 },
  { id: 'piedmont', name: 'Carolina Piedmont', lon: -80.5, lat: 35.4 },
  { id: 'heartland', name: 'Iowa & Missouri Heartland', lon: -93.4, lat: 40.6 },
  { id: 'kansas', name: 'Kansas & Nebraska Plains', lon: -98.6, lat: 39.6 },
  { id: 'alaska', name: 'Alaska', lon: -150, lat: 63 },
  { id: 'hawaii', name: 'Hawaiʻi', lon: -157, lat: 20.8 },
];

// States (FIPS → name, abbreviation)
export const STATES = {
  '01': ['Alabama', 'AL'], '02': ['Alaska', 'AK'], '04': ['Arizona', 'AZ'], '05': ['Arkansas', 'AR'], '06': ['California', 'CA'],
  '08': ['Colorado', 'CO'], '09': ['Connecticut', 'CT'], '10': ['Delaware', 'DE'], '11': ['District of Columbia', 'DC'], '12': ['Florida', 'FL'],
  '13': ['Georgia', 'GA'], '15': ['Hawaii', 'HI'], '16': ['Idaho', 'ID'], '17': ['Illinois', 'IL'], '18': ['Indiana', 'IN'],
  '19': ['Iowa', 'IA'], '20': ['Kansas', 'KS'], '21': ['Kentucky', 'KY'], '22': ['Louisiana', 'LA'], '23': ['Maine', 'ME'],
  '24': ['Maryland', 'MD'], '25': ['Massachusetts', 'MA'], '26': ['Michigan', 'MI'], '27': ['Minnesota', 'MN'], '28': ['Mississippi', 'MS'],
  '29': ['Missouri', 'MO'], '30': ['Montana', 'MT'], '31': ['Nebraska', 'NE'], '32': ['Nevada', 'NV'], '33': ['New Hampshire', 'NH'],
  '34': ['New Jersey', 'NJ'], '35': ['New Mexico', 'NM'], '36': ['New York', 'NY'], '37': ['North Carolina', 'NC'], '38': ['North Dakota', 'ND'],
  '39': ['Ohio', 'OH'], '40': ['Oklahoma', 'OK'], '41': ['Oregon', 'OR'], '42': ['Pennsylvania', 'PA'], '44': ['Rhode Island', 'RI'],
  '45': ['South Carolina', 'SC'], '46': ['South Dakota', 'SD'], '47': ['Tennessee', 'TN'], '48': ['Texas', 'TX'], '49': ['Utah', 'UT'],
  '50': ['Vermont', 'VT'], '51': ['Virginia', 'VA'], '53': ['Washington', 'WA'], '54': ['West Virginia', 'WV'], '55': ['Wisconsin', 'WI'],
  '56': ['Wyoming', 'WY'],
};


// State capitals (and Washington, DC), by state FIPS: [city, lon, lat, county FIPS the point must fall in].
// Checked against the map's own county shapes (scripts/check_capitals.py) before they are drawn.
export const CAPITALS = {
  '01': ['Montgomery', -86.300, 32.377, '01101'], '02': ['Juneau', -134.420, 58.302, '02110'], '04': ['Phoenix', -112.074, 33.448, '04013'],
  '05': ['Little Rock', -92.289, 34.746, '05119'], '06': ['Sacramento', -121.494, 38.576, '06067'], '08': ['Denver', -104.990, 39.739, '08031'],
  '09': ['Hartford', -72.685, 41.764, null], '10': ['Dover', -75.524, 39.158, '10001'], '11': ['Washington', -77.036, 38.895, '11001'],
  '12': ['Tallahassee', -84.280, 30.438, '12073'], '13': ['Atlanta', -84.388, 33.749, '13121'], '15': ['Honolulu', -157.858, 21.307, '15003'],
  '16': ['Boise', -116.202, 43.615, '16001'], '17': ['Springfield', -89.650, 39.798, '17167'], '18': ['Indianapolis', -86.158, 39.768, '18097'],
  '19': ['Des Moines', -93.609, 41.586, '19153'], '20': ['Topeka', -95.678, 39.048, '20177'], '21': ['Frankfort', -84.873, 38.201, '21073'],
  '22': ['Baton Rouge', -91.187, 30.451, '22033'], '23': ['Augusta', -69.779, 44.311, '23011'], '24': ['Annapolis', -76.492, 38.978, '24003'],
  '25': ['Boston', -71.058, 42.360, '25025'], '26': ['Lansing', -84.555, 42.733, '26065'], '27': ['Saint Paul', -93.090, 44.954, '27123'],
  '28': ['Jackson', -90.185, 32.299, '28049'], '29': ['Jefferson City', -92.173, 38.577, '29051'], '30': ['Helena', -112.036, 46.589, '30049'],
  '31': ['Lincoln', -96.700, 40.814, '31109'], '32': ['Carson City', -119.767, 39.164, '32510'], '33': ['Concord', -71.538, 43.208, '33013'],
  '34': ['Trenton', -74.760, 40.220, '34021'], '35': ['Santa Fe', -105.938, 35.687, '35049'], '36': ['Albany', -73.756, 42.653, '36001'],
  '37': ['Raleigh', -78.639, 35.780, '37183'], '38': ['Bismarck', -100.784, 46.808, '38015'], '39': ['Columbus', -82.999, 39.961, '39049'],
  '40': ['Oklahoma City', -97.516, 35.468, '40109'], '41': ['Salem', -123.035, 44.943, '41047'], '42': ['Harrisburg', -76.887, 40.273, '42043'],
  '44': ['Providence', -71.413, 41.824, '44007'], '45': ['Columbia', -81.035, 34.001, '45079'], '46': ['Pierre', -100.351, 44.368, '46065'],
  '47': ['Nashville', -86.781, 36.163, '47037'], '48': ['Austin', -97.743, 30.267, '48453'], '49': ['Salt Lake City', -111.891, 40.761, '49035'],
  '50': ['Montpelier', -72.576, 44.260, '50023'], '51': ['Richmond', -77.436, 37.541, '51760'], '53': ['Olympia', -122.900, 47.038, '53067'],
  '54': ['Charleston', -81.633, 38.350, '54039'], '55': ['Madison', -89.401, 43.073, '55025'], '56': ['Cheyenne', -104.820, 41.140, '56021'],
};
