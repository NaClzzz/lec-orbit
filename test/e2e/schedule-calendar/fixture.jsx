import { SchedulePage } from '../../../src/pages/schedule';
import { useCalendarStore } from '../../../src/stores/useCalendarStore';
import { useScheduleStore } from '../../../src/stores/useScheduleStore';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import { OrbitUIProvider } from '../../../src/components/ui/OrbitUIProvider';
import { OrbitScheduleCalendar } from '../../../src/pages/schedule/OrbitScheduleCalendar';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';

const today = '2026-12-02';
const events = [
  { id: '1', title: '课程', start: today + 'T09:00', end: today + 'T11:00' },
  { id: '2', title: '组会', start: today + 'T10:00', end: today + 'T12:00' },
  { id: '3', title: '纪念日', allDay: true, start: today },
];
const result = window.calendarFixture = { overlays: () => useOrbitStore.getState().activeOverlayCount };

/** 使用与工作台相同的受控入口，记录真实 DOM 手势触发的槽位与快捷动作。 */
function Fixture() {
  const [workbench, setWorkbench] = useState(false);
  result.showWorkbench = () => {
    const calendarId = 'cal_personal';
    const team = { id: 'team', calendarId, source: 'studio', creatorId: 'fixture', title: '评审会议', allDay: false,
      startDate: today, endDate: today, startTime: '14:00', endTime: '15:00', description: '', location: '' };
    useScheduleStore.setState({ loadAll: async () => {} });
    useOrbitStore.setState({ auth: { authenticated: false, profile: { subject: 'fixture' } } });
    useCalendarStore.setState({
      viewMode: 'day', selectedDate: today, sidebarOpen: true, studioEvents: [team],
      categories: [{ id: calendarId, name: '个人日程', color: '#3469bc', visible: true, isBuiltin: true }],
      loadSnapshot: async () => {},
      rsvpStudioEvent: async (id, status) => { result.response = { id, status }; return team; },
      deleteEvent: async id => { result.deleted = id; },
    });
    setWorkbench(true);
  };
  result.modalCount = () => useOrbitStore.getState().uiProviderOverlayCount;
  const [view, setView] = useState('week');
  const [date, setDate] = useState(today);
  return <OrbitUIProvider colorScheme="light" syncNativeOverlay>
    <main style={{ height: 640 }}>{workbench ? <SchedulePage /> : <OrbitScheduleCalendar view={view} onViewChange={setView} date={date} onDateChange={setDate}
      today={today} events={events} weekStartsOn={1} maxEventsPerDay={1} onSlotClick={slot => { result.slot = slot; }}
      renderEventPopover={(event, { close }) => <button onClick={() => { result.accepted = event.id; close(); }}>接受</button>} />}</main>
  </OrbitUIProvider>;
}
createRoot(document.querySelector('#root')).render(<Fixture />);
