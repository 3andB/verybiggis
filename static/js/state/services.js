// Context that carries the service instances (GeoAmCan, SubQ) to components.
import { createContext, useContext } from '../lib/preact.js';
export const Services = createContext(null);
export const useServices = () => useContext(Services);
