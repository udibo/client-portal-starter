import { createContext, useContext } from "react";

export interface AppSettings {
  hasSession: boolean;
  accountUrl: string;
  isDevelopment: boolean;
}

export const AppContext = createContext<AppSettings>({
  hasSession: false,
  accountUrl: "",
  isDevelopment: false,
});
export function useAppSettings(): AppSettings {
  return useContext(AppContext);
}
