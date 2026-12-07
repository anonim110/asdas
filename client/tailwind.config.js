import defaultTheme from 'tailwindcss/defaultTheme';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Arial', 'Helvetica Neue', ...defaultTheme.fontFamily.sans],
      },
      colors: {
        brand: {
          DEFAULT: '#C44336',
          hover: '#A9362D',
          soft: '#D9897E',
        },
        accent: {
          DEFAULT: '#66705B',
          hover: '#525B49',
          soft: '#AEB5A4',
        },
      },
      boxShadow: {
        soft: '0 10px 24px -20px rgba(0, 0, 0, 0.4)',
        lift: '0 8px 18px -16px rgba(0, 0, 0, 0.45)',
      },
      keyframes: {
        'heart-burst': {
          '0%': { opacity: '0', transform: 'scale(0.3)' },
          '25%': { opacity: '1', transform: 'scale(1.15)' },
          '45%': { transform: 'scale(0.95)' },
          '70%': { opacity: '1', transform: 'scale(1)' },
          '100%': { opacity: '0', transform: 'scale(1.25) translateY(-14px)' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'page-enter': {
          '0%': { opacity: '0', transform: 'translateY(3px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'feed-enter': {
          '0%': { opacity: '0', transform: 'translateY(3px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'avatar-reveal': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'nav-pop': {
          '0%': { transform: 'scale(0.94)' },
          '100%': { transform: 'scale(1)' },
        },
        'modal-enter': {
          '0%': { opacity: '0', transform: 'translateY(10px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'slide-up': {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'scale-in': {
          '0%': { opacity: '0', transform: 'scale(0.98)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        'pop': {
          '0%': { transform: 'scale(1)' },
          '45%': { transform: 'scale(1.18)' },
          '100%': { transform: 'scale(1)' },
        },
        'toast-in': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        shimmer: {
          '100%': { transform: 'translateX(100%)' },
        },
        'heart-burst': {
          '0%': { transform: 'scale(0)', opacity: '0.8' },
          '100%': { transform: 'scale(2.1)', opacity: '0' },
        },
        'message-in': {
          '0%': { opacity: '0', transform: 'translateY(4px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'story-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'typing-dot': {
          '0%, 60%, 100%': { transform: 'translateY(0)', opacity: '0.4' },
          '30%': { transform: 'translateY(-3px)', opacity: '1' },
        },
        'bar-grow': {
          from: { width: '0%' },
        },
        'like-particle': {
          '0%': { transform: 'rotate(var(--angle)) translateY(-6px) scale(1)', opacity: '1' },
          '100%': { transform: 'rotate(var(--angle)) translateY(-26px) scale(0)', opacity: '0' },
        },
        'ring-spin': {
          to: { transform: 'rotate(360deg)' },
        },
        'fade-out': {
          '0%': { opacity: '1' },
          '100%': { opacity: '0' },
        },
        'modal-exit': {
          '0%': { opacity: '1', transform: 'translateY(0)' },
          '100%': { opacity: '0', transform: 'translateY(8px)' },
        },
        'toast-out': {
          '0%': { opacity: '1', transform: 'translateY(0) scale(1)' },
          '100%': { opacity: '0', transform: 'translateY(8px) scale(0.97)' },
        },
        'toast-progress': {
          '0%': { transform: 'scaleX(1)' },
          '100%': { transform: 'scaleX(0)' },
        },
        'sheet-up': {
          '0%': { transform: 'translateY(100%)' },
          '100%': { transform: 'translateY(0)' },
        },
        'sheet-down': {
          '0%': { transform: 'translateY(0)' },
          '100%': { transform: 'translateY(100%)' },
        },
        'call-in': {
          '0%': { opacity: '0', transform: 'scale(1.02)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        'call-out': {
          '0%': { opacity: '1', transform: 'scale(1)' },
          '100%': { opacity: '0', transform: 'scale(0.985)' },
        },
        'call-ripple': {
          '0%': { transform: 'scale(0.92)', opacity: '0.5' },
          '100%': { transform: 'scale(2.1)', opacity: '0' },
        },
        'call-wiggle': {
          '0%, 100%': { transform: 'rotate(0deg)' },
          '15%': { transform: 'rotate(-16deg)' },
          '30%': { transform: 'rotate(14deg)' },
          '45%': { transform: 'rotate(-10deg)' },
          '60%': { transform: 'rotate(8deg)' },
          '75%': { transform: 'rotate(0deg)' },
        },
        'float-up': {
          '0%': { opacity: '0', transform: 'translateY(14px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'status-blink': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.45' },
        },
      },
      animation: {
        'heart-burst': 'heart-burst 0.75s cubic-bezier(0.2, 0.9, 0.3, 1.2) both',
        'fade-in': 'fade-in 0.2s ease-out',
        'page-enter': 'page-enter 0.16s ease-out',
        'feed-enter': 'feed-enter 0.2s ease-out both',
        'avatar-reveal': 'avatar-reveal 0.16s ease-out',
        'nav-pop': 'nav-pop 0.16s ease-out',
        'modal-enter': 'modal-enter 0.18s ease-out',
        'slide-up': 'slide-up 0.2s ease-out',
        'scale-in': 'scale-in 0.15s ease-out',
        pop: 'pop 0.28s ease-out',
        'heart-burst': 'heart-burst 0.45s ease-out forwards',
        'message-in': 'message-in 0.16s ease-out both',
        'story-in': 'story-in 0.18s ease-out both',
        'typing-dot': 'typing-dot 1.2s ease-in-out infinite',
        'bar-grow': 'bar-grow 0.55s ease-out both',
        'like-particle': 'like-particle 0.5s ease-out forwards',
        'ring-spin': 'ring-spin 5s linear infinite',
        'fade-out': 'fade-out 0.14s ease-in forwards',
        'modal-exit': 'modal-exit 0.14s ease-in forwards',
        'toast-in': 'toast-in 0.28s cubic-bezier(0.2, 0.8, 0.2, 1) both',
        'toast-out': 'toast-out 0.16s ease-in forwards',
        'toast-progress': 'toast-progress 3.2s linear forwards',
        'sheet-up': 'sheet-up 0.3s cubic-bezier(0.2, 0.8, 0.2, 1) both',
        'sheet-down': 'sheet-down 0.16s ease-in forwards',
        'call-in': 'call-in 0.26s cubic-bezier(0.2, 0.7, 0.2, 1) both',
        'call-out': 'call-out 0.22s ease-in forwards',
        'call-ripple': 'call-ripple 2.6s cubic-bezier(0.2, 0.6, 0.3, 1) infinite',
        'call-wiggle': 'call-wiggle 1.6s ease-in-out infinite',
        'float-up': 'float-up 0.36s cubic-bezier(0.2, 0.7, 0.2, 1) both',
        'status-blink': 'status-blink 1.4s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
