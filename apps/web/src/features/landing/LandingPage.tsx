// Решение владельца: лендинг открывается и вошедшему — тогда кнопки ведут в `/app`, а не на `/login`.
import { useBrand } from "@/brands";
import { BrandSlot } from "@/shared/brand/BrandSlot";
import { Achievements } from "./Achievements";
import { FaqChat } from "./FaqChat";
import { FinalCta } from "./FinalCta";
import { Hero } from "./Hero";
import { Friends } from "./Friends";
import { HowItWorks } from "./HowItWorks";
import { LandingFooter } from "./LandingFooter";
import { LandingNav } from "./LandingNav";
import { PhonePlay } from "./PhonePlay";
import { LandingAuth } from "./PlayButton";
import { PartnerSubscription } from "./PartnerSubscription";
import { Plans } from "./Plans";
import { TechScene } from "./tech/TechScene";
import { WaysToPlay } from "./WaysToPlay";

export function LandingPage({ signedIn = false }: { signedIn?: boolean }) {
  const { monetization } = useBrand();
  return (
    <LandingAuth value={{ signedIn }}>
      {/* `clip`, а не `hidden`: иначе блок станет контейнером прокрутки и сломает `sticky` сцены. */}
      <div className="landing min-h-dvh overflow-x-clip bg-brand-bg font-sans text-brand-text antialiased">
        <LandingNav />
        <main>
          <Hero />
          <HowItWorks />
          <TechScene />
          <PhonePlay />
          <Friends />
          <WaysToPlay />
          <BrandSlot
            name="landingPlans"
            fallback={monetization.kind === "own" ? Plans : PartnerSubscription}
          />
          <Achievements />
          <FaqChat />
          <FinalCta />
        </main>
        <LandingFooter />
      </div>
    </LandingAuth>
  );
}
