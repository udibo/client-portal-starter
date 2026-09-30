import { createContext, useContext } from "react";
import { callApi } from "@/api-client.ts";

export interface ApiClient {
  callApi: typeof callApi;
}

/** The app API transport for this React tree; defaults to authenticated browser requests. */
export const ApiContext = createContext<ApiClient>({ callApi });

export function useApiClient(): ApiClient {
  return useContext(ApiContext);
}
