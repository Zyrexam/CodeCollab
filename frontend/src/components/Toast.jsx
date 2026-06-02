import { useEffect, useState } from 'react';
import './Toast.css';

export default function Toast({ message, show }) {
  return (
    <div className={`toast${show ? ' toast--show' : ''}`}>
      {message}
    </div>
  );
}

export function useToast() {
  const [show, setShow] = useState(false);
  const [message, setMessage] = useState('');
  const timerRef = { current: null };

  const trigger = (msg = 'Copied') => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setMessage(msg);
    setShow(true);
    timerRef.current = setTimeout(() => setShow(false), 1800);
  };

  return { show, message, trigger };
}
