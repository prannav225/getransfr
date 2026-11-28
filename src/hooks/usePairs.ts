import { useEffect, useState } from "react";
import { getPairs, onPairsChange, PairedDevice } from "@/services/pairStore";

export function usePairs(): PairedDevice[] {
  const [pairs, setPairs] = useState(getPairs);
  useEffect(() => onPairsChange(() => setPairs(getPairs())), []);
  return pairs;
}
