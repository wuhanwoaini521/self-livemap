import { HouseIcon } from "@phosphor-icons/react/dist/csr/House";
import { PersonSimpleWalkIcon } from "@phosphor-icons/react/dist/csr/PersonSimpleWalk";
import { BicycleIcon } from "@phosphor-icons/react/dist/csr/Bicycle";
import { BusIcon } from "@phosphor-icons/react/dist/csr/Bus";
import { UsersIcon } from "@phosphor-icons/react/dist/csr/Users";
import { ShoppingCartIcon } from "@phosphor-icons/react/dist/csr/ShoppingCart";
import { MapPinIcon } from "@phosphor-icons/react/dist/csr/MapPin";
import { BuildingsIcon } from "@phosphor-icons/react/dist/csr/Buildings";
import { LightbulbIcon } from "@phosphor-icons/react/dist/csr/Lightbulb";
import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { CrosshairIcon } from "@phosphor-icons/react/dist/csr/Crosshair";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CircleHalfIcon } from "@phosphor-icons/react/dist/csr/CircleHalf";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { CheckCircleIcon } from "@phosphor-icons/react/dist/csr/CheckCircle";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { StarIcon } from "@phosphor-icons/react/dist/csr/Star";

const icons = {
  home: HouseIcon,
  commute: PersonSimpleWalkIcon,
  walking: PersonSimpleWalkIcon,
  riding: BicycleIcon,
  transit: BusIcon,
  pair: UsersIcon,
  amenities: ShoppingCartIcon,
  pin: MapPinIcon,
  building: BuildingsIcon,
  bulb: LightbulbIcon,
  clock: ClockIcon,
  search: MagnifyingGlassIcon,
  locate: CrosshairIcon,
  down: CaretDownIcon,
  split: CircleHalfIcon,
  filters: SlidersHorizontalIcon,
  ready: CheckCircleIcon,
  check: CheckIcon,
  spark: SparkleIcon,
  arrow: ArrowRightIcon,
  plus: PlusIcon,
  star: StarIcon,
};

const solid = new Set(["split", "pin", "pair", "amenities", "ready", "spark", "star"]);

export function UiIcon({ name }: { name: keyof typeof icons }) {
  const Glyph = icons[name];
  return <Glyph aria-hidden="true" className={"ui-icon ui-" + name} size="1.15em"
    weight={solid.has(name) ? "fill" : "regular"} />;
}
