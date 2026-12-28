interface RulesQuickModalProps {
  onClose: () => void;
}

export function RulesQuickModal({ onClose }: RulesQuickModalProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="balatro-panel modal-card"
        data-testid="rules-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title">📖 חוקי ויסט ישראלי</h2>
          <button
            type="button"
            className="balatro-btn balatro-btn--sm"
            onClick={onClose}
            aria-label="סגור חוקים"
          >
            ✕ סגור
          </button>
        </div>

        <div className="rules-section">
          <h3>1. שלב ההכרזות המאוחד ושינוי שליט</h3>
          <ul>
            <li>
              מינימום פתיחה עם שליט: <span className="ltr-num">5</span>. מינימום ללא שליט (
              <span className="ltr-num">NT</span>): <span className="ltr-num">max(7, minBid)</span>.
            </li>
            <li>
              לאחר שנקבע שליט, כל שחקן בתורו יכול <strong>להשאיר את השליט</strong> ולהכריז חוזה (
              <span className="ltr-num">0–13</span>), או <strong>לשנות שליט</strong> בהכרזה גבוהה יותר (או{' '}
              <span className="ltr-num">NT</span> באותו מספר מ-7 ומעלה). שינוי שליט מאפס את כל החוזים הקודמים!
            </li>
            <li>
              <strong>חוק ה-13:</strong> השחקן ה-4 שמשאיר את השליט אינו רשאי להכריז מספר שמשלים את סכום החוזים ל-
              <span className="ltr-num">13</span> בדיוק.
            </li>
          </ul>
        </div>

        <div className="rules-section">
          <h3>2. פריש (Frisch)</h3>
          <p>
            אם כל 4 השחקנים עוברים ללא פתיחה, כל שחקן מעביר 3 קלפים שמאלה (בעיניים עצומות — רואים את הקלפים הנכנסים רק לאחר הבחירה). מותרים עד 3 פרישים; אם כולם עוברים גם אחרי הפריש ה-3, הסיבוב מתבטל והקלפים מחולקים מחדש.
          </p>
        </div>

        <div className="rules-section">
          <h3>3. מהלך המשחק (13 לקיחות)</h3>
          <p>
            הכרוז מוביל ראשון. חובה לעקוב אחר הצורה המובילה אם יש ממנה ביד; אחרת ניתן לזרוק או לחתוך בשליט (פרט ל-NT).
          </p>
        </div>

        <div className="rules-section">
          <h3>4. שיטת הניקוד (למעלה UP / למטה DOWN)</h3>
          <ul>
            <li>
              חוזה <span className="ltr-num">n ≥ 1</span> מדויק:{' '}
              <span className="ltr-num">n² + 10</span> (לדוגמה <span className="ltr-num">3 ← +19</span>,{' '}
              <span className="ltr-num">5 ← +35</span>).
            </li>
            <li>
              חוזה <span className="ltr-num">n ≥ 1</span> נפילה (<span className="ltr-num">d = |k - n|</span>):{' '}
              <span className="ltr-num">-10 × d</span>.
            </li>
            <li>
              חוזה <span className="ltr-num">0</span> הצלחה במשחק <strong>למטה (Down)</strong>:{' '}
              <span className="ltr-num">+50</span>; במשחק <strong>למעלה (Up)</strong>:{' '}
              <span className="ltr-num">+25</span>.
            </li>
            <li>
              חוזה <span className="ltr-num">0</span> נפילה (<span className="ltr-num">k ≥ 1</span>):{' '}
              <span className="ltr-num">-50 + 10 × (k - 1)</span> (לקיחה 1 ← <span className="ltr-num">-50</span>, 2 ←{' '}
              <span className="ltr-num">-40</span>).
            </li>
            <li>
              במקרה של שוויון במקום הראשון בסיום המשחק — משחקים סיבובי שובר שוויון עד למנצח יחיד.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
