import { createContext, useContext } from "react";

export interface TitleContextValue {
  title?: string;
  setTitle: (newTitle: string) => void;
}

export const TitleContext = createContext<TitleContextValue>({
  title: "Novel.Yes",
  setTitle: () => {},
});

export function useTitleContext() {
  return useContext(TitleContext);
}
