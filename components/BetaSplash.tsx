import React from 'react';
import { ArrowRight } from 'lucide-react';

interface BetaSplashProps {
  onContinue: () => void;
}

const BetaSplash: React.FC<BetaSplashProps> = ({ onContinue }) => {
  const [showTelegram, setShowTelegram] = React.useState(false);

  const handleContinueToApp = () => {
    setShowTelegram(true);
  };

  const handleFinalize = (joinLink?: string) => {
    if (joinLink) {
      window.open(joinLink, '_blank');
    }
    onContinue();
  };

  return (
    <div className="relative min-h-dvh w-full bg-[#000000] text-white flex items-center justify-center overflow-hidden">
      {/* Background Effects */}
      <div className="absolute inset-0">
        <div className="absolute top-[-20%] right-[-10%] w-[800px] h-[800px] bg-indigo-600/15 rounded-full blur-[160px] animate-pulse" />
        <div className="absolute bottom-[-15%] left-[-10%] w-[700px] h-[700px] bg-[#FF4F01]/8 rounded-full blur-[140px]" />
        <div className="absolute top-[40%] left-[50%] -translate-x-1/2 w-[600px] h-[600px] bg-indigo-500/5 rounded-full blur-[120px]" />
      </div>

      {/* Beta Badge - Top Left */}
      <div className="fixed top-5 left-5 sm:top-6 sm:left-6 z-20 text-white/70 text-[14px] font-black uppercase tracking-[0.3em]">
        BETA
      </div>

      {/* Content */}
      <div className="relative z-10 w-full max-w-5xl mx-auto px-8 py-14 flex flex-col items-center text-center animate-in fade-in duration-700">

        {/* Brand */}
        <h1 className="text-[56px] sm:text-[72px] font-black tracking-tight leading-[0.95] mb-7">
          JFX JOURNAL
        </h1>

        {/* Hero Message — one concise line */}
        <p className="text-[23px] sm:text-[28px] font-semibold text-zinc-100 max-w-3xl leading-snug mb-16">
          Your early feedback shapes what this tool becomes.
        </p>

        {/* CTA */}
        {!showTelegram ? (
          <button
            onClick={handleContinueToApp}
            className="inline-flex items-center gap-3 px-12 py-5 bg-[#FF4F01] hover:bg-[#E64601] text-white rounded-2xl font-black text-[16px] shadow-xl shadow-[#FF4F01]/25 transition-all hover:scale-[1.03] hover:shadow-[#FF4F01]/40 active:scale-[0.97]"
          >
            Continue to App
            <ArrowRight size={24} />
          </button>
        ) : (
          <div className="flex flex-col items-center gap-4 animate-in fade-in slide-in-from-bottom-3 duration-500">
            <button
              onClick={() => handleFinalize('https://t.me/+w_KvKM5HESYyMTdk')}
              className="inline-flex items-center gap-3 px-12 py-5 bg-[#0088cc] hover:bg-[#0077b3] text-white rounded-2xl font-black text-[16px] shadow-xl shadow-[#0088cc]/25 transition-all hover:scale-[1.03] hover:shadow-[#0088cc]/40 active:scale-[0.97]"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="currentColor"
                className="shrink-0"
              >
                <path d="M20.665 3.717l-17.73 6.837c-1.21.486-1.203 1.161-.222 1.462l4.552 1.42 10.532-6.645c.498-.303.953-.14.578.192l-8.533 7.701-.33 4.955c.488 0 .702-.223.974-.485l2.338-2.27 4.861 3.59c.896.494 1.54.24 1.763-.829l3.185-15.01c.326-1.309-.5-1.902-1.356-1.513z" />
              </svg>
              Join Telegram Channel
            </button>
            <button
              onClick={() => handleFinalize('https://chat.whatsapp.com/BjvPuBPUezo5ZjwBAvp2GN?s=sh&p=a&iam=2')}
              className="inline-flex items-center gap-3 px-12 py-5 bg-[#25D366] hover:bg-[#1EBE5B] text-white rounded-2xl font-black text-[16px] shadow-xl shadow-[#25D366]/25 transition-all hover:scale-[1.03] hover:shadow-[#25D366]/40 active:scale-[0.97]"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="currentColor"
                className="shrink-0"
                aria-hidden="true"
              >
                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
              </svg>
              Join WhatsApp Group
            </button>
            <button
              onClick={() => handleFinalize()}
              className="text-[13px] font-bold text-zinc-400 hover:text-zinc-200 transition-colors uppercase tracking-widest cursor-pointer underline underline-offset-4"
            >
              Skip
            </button>
          </div>
        )}

      </div>
    </div>
  );
};

export default BetaSplash;
